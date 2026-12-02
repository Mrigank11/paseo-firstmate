/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The captain's page in real Chrome, fed by the real deck over its real websocket. Flows: what the page draws, how it stays
// live, and what a click or comment does all the way to the first mate and the crew. One Chrome for the file.
process.env.TZ = "UTC";
import { after, before, describe, it as test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { chrome, closeChrome, openPage, rig, text, until, type Task } from "./harness.ts";
import { FakeCanvas, summary } from "../test/fake-canvas.ts";

before(async () => { await chrome(); }); // the browser starts before the first test is timed
after(closeChrome);
void chromium;

const ASK = { id: "a1", text: "Postgres or SQLite?", since: "2026-10-21T09:00:00Z", options: ["Postgres", "SQLite"] };
const crew = (id: string, task: string, status: "idle" | "running" = "running") => ({ id, status, labels: { "fm.task": task, "fm.project": "demo" } });
const FLEET: Task[] = [
  { id: "pick", intent: "x", title: "Pick stack", state: "active", project: "demo", asks: [ASK] },
  { id: "api", intent: "x", title: "Ship API", state: "active", project: "demo" },
  { id: "fin", intent: "x", title: "Finished", state: "done", project: "demo" },
  { id: "nxt", intent: "x", title: "Later", state: "queued", project: "demo" },
];
const AGENTS = [crew("ag-pick", "pick", "idle"), crew("ag-api", "api")];
const FILES = { "state/tasks/fin/card.md": "Shipped the migration and checked it twice.\n" };
const lanes = (p: import("playwright-core").Page) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll("#live article.task")].map((a) => [a.id.slice(2), a.closest("details.grp, section")?.id])));

// Each test builds its own deck, root and page, so they run side by side in the one shared Chrome.
describe("the captain's page", { concurrency: 4 }, () => {
  test("every task is drawn once, in the lane its stage puts it in", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    assert.deepEqual(await lanes(p), { pick: "g-you", api: "g-running", nxt: "g-next", fin: "g-doneu" });
    assert.deepEqual(p.errors, []);
    await p.close(); r.stop();
  });

  test("a task that needs the captain shows its question as buttons, each with the side it will go to", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll("#t-pick button.opt")].map((b) => b.textContent)), ["Postgres", "SQLite"]);
    assert.equal(await text(p, "#t-pick .rt-n"), "→ first mate");
    assert.equal(await text(p, "#t-pick .rt-s"), "→ crew · Shift");
    await p.close(); r.stop();
  });

  test("the navigator counts each stage and its titles jump to the card", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll("#tn-fl .tn-h")].map((h) => h.textContent)), ["Needs you1", "Running1", "Next up1", "Done1"]);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll("#tn-fl .tn-a")].map((a) => a.textContent)), ["Pick stack", "Ship API", "Later", "Finished"]);
    await p.close(); r.stop();
  });

  test("a finished task opens to its card, loaded when asked for", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    assert.equal(await text(p, "#t-fin .lzb"), "");
    await p.evaluate(() => { (document.getElementById("g-doneu") as HTMLDetailsElement).open = true; (document.querySelector("#t-fin details > summary") as HTMLElement).click(); });
    await until(async () => /Shipped the migration/.test((await text(p, "#t-fin .lzb")) ?? ""), "the card text arrives over the socket");
    await p.close(); r.stop();
  });

  test("a hostile title and card stay text: nothing runs, nothing is injected", async () => {
    const evil = `<img src=x onerror="window.__pwn=1"><script>window.__pwn=2</script>`;
    const r = await rig([{ id: "evil", intent: "x", title: evil, state: "done", project: "demo" }], { files: { "state/tasks/evil/card.md": evil + "\n" } });
    const p = await openPage(r);
    await p.evaluate(() => { (document.getElementById("g-doneu") as HTMLDetailsElement).open = true; (document.querySelector("#t-evil details > summary") as HTMLElement).click(); });
    await until(async () => ((await text(p, "#t-evil .lzb")) ?? "").length > 0, "the card arrives");
    assert.equal(await p.evaluate(() => (window as any).__pwn), undefined);
    assert.equal(await p.evaluate(() => document.querySelectorAll("#t-evil img, #t-evil script").length), 0);
    assert.match((await text(p, "#t-evil .ttl")) ?? "", /<img src=x/);
    await p.close(); r.stop();
  });

  test("a change on disk patches only that card: scroll, open folds and other cards' elements stay put", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => {
      (document.getElementById("g-doneu") as HTMLDetailsElement).open = true;
      (document.querySelector("#t-fin details > summary") as HTMLElement).click();
      document.body.style.minHeight = "6000px"; window.scrollTo(0, 300);
      (document.querySelector("#t-nxt .ttl") as any).__kept = true; (window as any).__reloads = 0;
    });
    r.rewrite(FLEET.map((t) => (t.id === "api" ? { ...t, title: "Ship the API v2" } : t)));
    await until(async () => (await text(p, "#t-api .ttl")) === "Ship the API v2", "the retitled card patches in");
    assert.equal(await p.evaluate(() => (document.querySelector("#t-nxt .ttl") as any).__kept), true, "an untouched card's element is the same element");
    assert.equal(await p.evaluate(() => (document.getElementById("g-doneu") as HTMLDetailsElement).open), true);
    assert.equal(await p.evaluate(() => Math.round(window.scrollY)), 300);
    await p.close(); r.stop();
  });

  test("a question appearing on disk moves its card from Running to Needs you without a reload", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => { (document.querySelector("#t-nxt") as any).__same = true; });
    r.rewrite(FLEET.map((t) => (t.id === "api" ? { ...t, asks: [{ ...ASK, id: "a1", text: "Ship it?", options: ["Yes", "No"] }] } : t)));
    r.world.upsert({ ...AGENTS[1], status: "idle" });
    r.deck.onAgentEvent("ag-api");
    await until(async () => (await lanes(p)).api === "g-you", "the card moves to Needs you");
    assert.equal(await p.evaluate(() => (document.querySelector("#t-nxt") as any).__same), true);
    assert.deepEqual(p.errors, []);
    await p.close(); r.stop();
  });

  test("a lost socket says so over the list, and the page catches up when the deck is back", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => (document.querySelector("#t-nxt .ttl") as any).__kept = true);
    const rf = await r.restart();
    await until(async () => /Reconnecting to the deck/.test((await text(p, "#fd-conn")) ?? ""), "the page says the deck is gone");
    r.rewrite(FLEET.map((t) => (t.id === "nxt" ? { ...t, title: "Moved while away" } : t)));
    await until(async () => (await text(p, "#t-nxt .ttl")) === "Moved while away", "the page catches up from its number");
    assert.equal(await p.evaluate(() => (document.getElementById("fd-conn") as HTMLElement).hidden), true);
    void rf;
    await p.close(); r.stop();
  });

  test("a read mark reaches the deck, and a card edited later is unread again", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => { (document.getElementById("g-doneu") as HTMLDetailsElement).open = true; (document.querySelector("#t-fin .mr") as HTMLElement).click(); });
    await until(() => { try { return /"t-fin"/.test(readFileSync(join(r.pdir, "ui-state.json"), "utf8")); } catch { return false; } }, "the mark is stored by the deck");
    await until(async () => (await lanes(p)).fin === "g-done", "the card moves from Done, unread to Done");
    writeFileSync(join(r.root, "state", "tasks", "fin", "card.md"), "Edited after it was read.\n");
    await until(async () => (await lanes(p)).fin === "g-doneu", "an edited card is unread again");
    await p.close(); r.stop();
  });

  test("picking an option reaches the first mate in the exact words, and the card shows the pick", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.click("#o-pick-a1-2");
    await until(() => r.world.sent.some((s) => s.id === "fm-1"), "the first mate is messaged");
    const msg = r.world.sent.find((s) => s.id === "fm-1")!.text;
    assert.match(msg, /^## Page comments · demo\n- \[t-pick#a1 · "Pick stack"\] \(c-[^)]+\) picked option "SQLite" for ask a1 \("Postgres or SQLite\?"\)/);
    assert.deepEqual(r.inbox().map((e) => e.choice), [{ task: "pick", ask: "a1", option: "SQLite", askText: "Postgres or SQLite?" }]);
    await until(async () => /You picked SQLite/.test((await text(p, "#t-pick")) ?? ""), "the page shows the pick");
    assert.equal(r.world.sent.filter((s) => s.id === "ag-pick").length, 0, "the crew was not messaged");
    await p.close(); r.stop();
  });

  test("the first mate's reply shows as answered on the card", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => (window as any).annotate(document.querySelector("#t-api .ttl")));
    await p.locator(".lavish-annotation-card textarea").fill("is this on track?");
    await p.locator(".lavish-send").click();
    await until(() => r.inbox().some((e) => e.delivered), "the comment is delivered");
    r.markAnswered();
    await until(async () => /answered/.test((await text(p, "#t-api")) ?? ""), "the card says answered");
    await p.close(); r.stop();
  });

  test("a click on an ask that has since closed is ignored, not shown as a pick", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.evaluate(() => { (window as any).__hold = true; });
    await p.click("#o-pick-a1-1"); // the captain clicks while the ask is still open on the page...
    r.rewrite(FLEET.map((t) => (t.id === "pick" ? { ...t, asks: [] } : t))); // ...and it closes before the click reaches the deck
    await until(async () => (await p.locator("#o-pick-a1-1").count()) === 0, "the page drops the closed ask");
    await p.evaluate(() => (window as any).__release());
    await until(() => r.world.sent.some((s) => s.id === "fm-1"), "the first mate is told");
    assert.match(r.world.sent.find((s) => s.id === "fm-1")!.text, /no longer open, ignored/);
    assert.equal(r.inbox()[0].stale, true);
    await p.close(); r.stop();
  });

  test("Shift on a first-mate question sends the pick straight to the crew, and the tag swaps while Shift is held", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await p.keyboard.down("Shift");
    await until(() => p.evaluate(() => document.documentElement.classList.contains("fd-shift")), "Shift is noticed");
    assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector("#t-pick .rt-s")!).display !== "none"), true);
    await p.click("#o-pick-a1-1", { modifiers: ["Shift"] });
    await p.keyboard.up("Shift");
    await until(() => r.world.sent.some((s) => s.id === "ag-pick"), "the crew is messaged");
    assert.match(r.world.sent.find((s) => s.id === "ag-pick")!.text, /Postgres/);
    assert.equal(r.world.sent.filter((s) => s.id === "fm-1").length, 0, "the first mate is not woken");
    assert.equal(r.inbox()[0].route, "crew");
    await p.close(); r.stop();
  });

  /** A running crew with an open canvas question, served by a stand-in agent-canvas (a separate program). */
  async function withCanvasQuestion() {
    const fc = await new FakeCanvas().start();
    fc.set(summary("ag-api", { openAsks: [{ id: "env", question: "Which change next?", blocking: true, options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }] }));
    const r = await rig(FLEET, { agents: AGENTS, files: FILES, canvas: fc.url });
    const p = await openPage(r);
    await until(async () => (await p.locator("#t-api .askbox.raw").count()) > 0, "the crew's canvas question reaches the page");
    return { fc, r, p, done: async () => { await p.close(); r.stop(); await fc.stop(); } };
  }

  test("the comment pop-up opens on Crew for a crew's canvas question, on First mate on a plain card, and what is queued goes where it says", async () => {
    const { r, p, done } = await withCanvasQuestion();
    const pressed = () => p.locator('.lavish-annotation-card .fd-to button[aria-pressed="true"]').textContent();
    await p.evaluate(() => (window as any).annotate(document.querySelector("#t-api .askbox.raw p, #t-api .askbox.raw .q, #t-api .askbox.raw")));
    assert.equal(await pressed(), "Crew");
    await p.evaluate(() => (window as any).annotate(document.querySelector("#t-api .ttl")));
    assert.equal(await pressed(), "First mate");
    await p.evaluate(() => (window as any).annotate(document.querySelector("#t-api .askbox.raw")));
    await p.locator(".lavish-annotation-card textarea").fill("take option A");
    await p.locator(".lavish-send").click();
    await until(() => r.world.sent.some((s) => s.id === "ag-api"), "the crew is messaged");
    assert.match(r.world.sent.find((s) => s.id === "ag-api")!.text, /take option A/);
    assert.ok(!/→ crew/.test(r.world.sent.find((s) => s.id === "ag-api")!.text), "the route stamp is stripped before delivery");
    await done();
  });

  test("a comment on a stamped spot in the crew's canvas reaches the first mate on the right task, with the crew's open question", async () => {
    const { r, p, done } = await withCanvasQuestion();
    await r.deck.ingest("demo", [{ prompt: "plan this one", selector: "p#k_t-api_2-1-1-0-0-0-3-0-2", tag: "p", text: "Option B only" } as any]);
    await until(() => r.world.sent.some((s) => s.id === "fm-1"), "the first mate is messaged");
    assert.match(r.world.sent.find((s) => s.id === "fm-1")!.text, /\[t-api · "Ship API" · canvas ask env: "Which change next\?"\] \(c-[^)]+\) "plan this one"/);
    assert.equal(r.inbox()[0].target, "t-api");
    await done();
  });

  test("a page-level comment always goes to the first mate, even when it was stamped for the crew", async () => {
    const r = await rig(FLEET, { agents: AGENTS, files: FILES });
    const p = await openPage(r);
    await r.deck.ingest("demo", [{ prompt: "→ crew: what is the plan overall?", selector: "body" }]);
    await until(() => r.world.sent.some((s) => s.id === "fm-1"), "the first mate is messaged");
    assert.match(r.world.sent.find((s) => s.id === "fm-1")!.text, /what is the plan overall\?/);
    assert.equal(r.world.sent.filter((s) => s.id === "ag-api" || s.id === "ag-pick").length, 0, "no crew is messaged");
    assert.equal(r.inbox()[0].route, undefined);
    await p.close(); r.stop();
  });
});
