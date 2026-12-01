/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The page in a real browser (Chrome through playwright-core, from a file:// URL) with a stand-in websocket: the test is
// the deck, pushing the messages the real feed makes. A change must change only what changed (scroll, folds, focus,
// selection and frames stay), a tab holds six tasks, a lost socket says so over the list and catches up, and what the
// browser owns (read marks, picks, the tab title) survives updates. Needs Chrome for Testing in ~/.cache/ms-playwright;
// it fails (not skips) when none can be launched. One browser at a time; XDG_CONFIG_HOME must be writable.
process.env.TZ = "UTC";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { loadProject, type ProjectModel } from "../server/state.ts";
import { renderProject, STALE_TEXT, type RenderOpts } from "../server/render.ts";
import { Feed } from "../server/feed.ts";
import type { UiState } from "../server/marks.ts";
import type { CanvasData } from "../server/canvas-port.ts";
import { summary } from "./fake-canvas.ts";

const here = dirname(fileURLToPath(import.meta.url));
const agents = JSON.parse(readFileSync(join(here, "fixtures", "agents.json"), "utf8"));
const model = loadProject(join(here, "fixtures", "root"), "deck-demo");
const labeled = Object.fromEntries(
  Object.entries({ "pick-db": "ag-pick", "ship-api": "ag-api", "done-live": "ag-done", "broke-build": "ag-broke" }).map(([task, id]) => [
    task,
    [{ id, status: agents[id].status, archived: false, createdAt: agents[id].createdAt }],
  ]),
);
const base: RenderOpts = {
  now: new Date("2026-10-21T10:15:30Z"),
  paseoAgentUrl: (id: string) => `http://paseo.test/agent/${id}`,
  tickSeconds: 20,
  labeled,
  feed: { base: "http://127.0.0.1:1", key: "k" },
};

/** Many finished tasks, each with notes of its own, so there is something to hold and to drop. */
function crowd(n = 12): ProjectModel {
  const m = structuredClone(model);
  const like = m.tasks.find((t) => t.id === "done-live")!;
  for (let i = 0; i < n; i++)
    m.tasks.push({ ...structuredClone(like), id: `done-${i}`, title: `Done ${i}`, card: `Card text of done ${i}`, notes: "", asks: [], depends_on: [] });
  return m;
}

function chromeForTesting(): string | undefined {
  const dir = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(dir)) return undefined;
  const builds = readdirSync(dir)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  return builds.map((d) => join(dir, d, "chrome-linux64", "chrome")).find((p) => existsSync(p));
}

let browser: Browser;
before(async () => {
  const xdg = join(tmpdir(), "deck-flicker-xdg");
  mkdirSync(xdg, { recursive: true });
  browser = await chromium.launch({
    executablePath: chromeForTesting(),
    env: { ...process.env, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? xdg } as Record<string, string>,
  });
});
after(async () => {
  await browser?.close();
});

/** The stand-in socket and Lavish, installed before the page's own script runs. */
const STAND_IN = () => {
  const w = window as any;
  w.__socks = [];
  w.WebSocket = class {
    url: string;
    readyState = 0;
    sent: any[] = [];
    onopen: any;
    onmessage: any;
    onclose: any;
    onerror: any;
    constructor(url: string) {
      this.url = url;
      w.__socks.push(this);
    }
    send(s: string) {
      this.sent.push(JSON.parse(s));
    }
    close() {
      this.readyState = 3;
    }
  };
  w.__queued = [];
  w.__sent = 0;
  w.__meta = [];
  w.lavish = {
    queuePrompt: (p: string, o: any) => w.__queued.push([p, { ...o, element: o.element?.id }]),
    sendQueuedPrompts: () => {
      w.__sent++;
    },
    setDocumentMeta: (m: any) => w.__meta.push(m),
  };
};

type Opts = { m?: ProjectModel; ui?: UiState; name?: string; clock?: boolean; render?: Partial<RenderOpts> };

/** A page open on the project, its socket connected, plus the deck side: a feed that renders and pushes. */
async function open(o: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deck-flicker-"));
  const render = (m: ProjectModel, more: Partial<RenderOpts> = {}) => renderProject(m, agents, { ...base, ...o.render, ...more });
  let current = o.m ?? model;
  writeFileSync(join(dir, "page.html"), render(current).page);
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, timezoneId: "UTC" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  if (o.clock) await page.clock.install({ time: new Date("2026-10-21T10:16:00Z") });
  await page.addInitScript(STAND_IN);
  if (o.name)
    await page.addInitScript((n) => {
      window.name = n;
    }, o.name);
  await page.goto("file://" + join(dir, "page.html"));
  const feed = new Feed();
  let ui: UiState = o.ui ?? { o: {}, r: {} };
  let sentSeq = 0;
  const raw = (msg: unknown) =>
    page.evaluate((m) => {
      const s = (window as any).__socks.at(-1);
      s.onmessage({ data: JSON.stringify(m) });
    }, msg);
  const last = () => page.evaluate(() => (window as any).__socks.at(-1).sent as any[]);
  /** The bodies the tab says it wants, sent the way the hub sends them. */
  const answer = async () => {
    const want: string[] = [...(await last())].reverse().find((m) => m.t === "want" || m.t === "hello")?.want ?? [];
    for (const id of want) {
      const b = feed.body(id);
      if (b) await raw({ t: "body", id, hash: b.hash, slots: b.slots, css: b.css });
    }
    return want;
  };
  const push = async (m: ProjectModel = current, more: Partial<RenderOpts> = {}, now = "2026-10-21T10:15:30Z") => {
    current = m;
    feed.update(render(m, more).view, ui, new Date(now));
    const msg = feed.since(sentSeq);
    if (msg) {
      sentSeq = msg.seq;
      await raw(msg);
    }
    await answer();
  };
  const connect = () =>
    page.evaluate(() => {
      const s = (window as any).__socks.at(-1);
      s.readyState = 1;
      s.onopen();
    });
  await connect();
  const drop = () =>
    page.evaluate(() => {
      const s = (window as any).__socks.at(-1);
      s.readyState = 3;
      s.onclose();
    });
  /** Which cards carry something inside a fold. */
  const holding = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#live article.task")]
        .filter((a) => [...a.querySelectorAll("details")].some((d) => [...d.children].some((c) => c.tagName !== "SUMMARY" && c.innerHTML.length > 0)))
        .map((a) => a.id.slice(2)),
    );
  const openCard = async (id: string) => {
    await page.evaluate((id) => {
      const g = document.querySelector(`#t-${id}`)!.closest("details.grp") as HTMLDetailsElement | null;
      if (g) g.open = true;
      (document.querySelector(`#t-${id} details > summary`) as HTMLElement).click();
    }, id);
    await answer();
  };
  return {
    page,
    errors,
    feed,
    push,
    raw,
    last,
    answer,
    connect,
    drop,
    holding,
    openCard,
    setUi: (u: UiState) => {
      ui = u;
    },
    model: () => current,
  };
}
const text = (page: Page, q: string) => page.evaluate((q) => document.querySelector(q)?.textContent ?? null, q);

test("the first message draws the list; the socket is asked with the page's key and says what it has", async () => {
  const p = await open();
  assert.equal(await text(p.page, "#fd-loading"), "Loading the tasks…");
  assert.equal(await p.page.evaluate(() => (window as any).__socks[0].url), "ws://127.0.0.1:1/deck-demo/feed?k=k");
  assert.deepEqual((await p.last())[0], { t: "hello", epoch: "", seq: 0, want: [], have: {} });
  await p.push();
  assert.equal(await p.page.evaluate(() => document.querySelectorAll("#live article.task").length), 10);
  assert.equal(await text(p.page, "#fd-loading"), null);
  assert.equal(await text(p.page, '[data-slot="stamp"]'), "2026-10-21 10:15 UTC");
  assert.ok(await p.page.evaluate(() => document.querySelectorAll("#tn-fl .tn-a").length === 10 && !(document.getElementById("tn") as HTMLElement).hidden));
  // the task that needs the captain is held without asking: its context is on the page
  assert.deepEqual(await p.holding(), ["pick-db"]);
  assert.match((await text(p.page, "#t-pick-db details.actx"))!, /Why this matters/);
  assert.ok(
    await p.page.evaluate(() => !!document.querySelector('#t-pick-db [id^="k_x-pick-db-a1_"], #t-pick-db [id^="k_a-pick-db-a1_"]')),
    "deep elements are stamped so a comment can be placed",
  );
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a change patches only what changed: scroll, folds, focus, selection, frames and other cards stay", async () => {
  const p = await open();
  await p.push();
  await p.openCard("done-live");
  await p.page.evaluate(() => {
    const w = window as any;
    // a frame inside a held card's canvas, as a saved "Final canvas" can carry
    const probe = document.createElement("iframe");
    probe.id = "probe";
    probe.srcdoc = "<p>x</p>";
    document.querySelector("#t-done-live")!.appendChild(probe);
    w.__probe = probe;
    w.__loads = 0;
    probe.addEventListener("load", () => w.__loads++);
    (document.getElementById("g-done") as HTMLDetailsElement).open = true;
    document.body.style.minHeight = "6000px";
    window.scrollTo(0, 400);
    (document.querySelector("#g-done > summary") as HTMLElement).focus();
    const r = document.createRange();
    r.selectNodeContents(document.querySelector("#t-pick-db .ttl")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await p.page.waitForTimeout(300);
  await p.page.evaluate(() => {
    const w = window as any;
    w.__loads = 0;
    w.__sel = getSelection()!.toString();
    w.__scroll = window.scrollY;
    w.__focus = document.activeElement;
    w.__cards = new Map([...document.querySelectorAll("#live article.task")].map((a) => [a.id, a]));
    w.__touched = new Set();
    new MutationObserver((rs) => {
      for (const r of rs) {
        const t = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as Element;
        const c = t.closest("article.task");
        if (c) w.__touched.add(c.id);
      }
    }).observe(document.getElementById("live")!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const m = structuredClone(p.model());
  m.tasks.find((t) => t.id === "ship-api")!.title = "Ship the API today";
  // the two cards that name it ("after", "then") change with it; the other seven are not touched
  await p.push(m, {}, "2026-10-21T10:16:05Z");
  const s = await p.page.evaluate(() => {
    const w = window as any;
    return {
      title: document.querySelector("#t-ship-api .ttl")!.textContent,
      touched: [...w.__touched],
      same: [...w.__cards].every(([id, a]: any) => document.getElementById(id) === a),
      loads: w.__loads,
      probe: w.__probe.isConnected,
      sel: getSelection()!.toString() === w.__sel && !!w.__sel,
      scroll: window.scrollY === w.__scroll,
      focus: document.activeElement === w.__focus,
      open: (document.getElementById("g-done") as HTMLDetailsElement).open && (document.getElementById("lz-done-live") as HTMLDetailsElement).open,
    };
  });
  assert.deepEqual(s, {
    title: "Ship the API today",
    touched: ["t-pick-db", "t-ship-api", "t-write-docs"],
    same: true,
    loads: 0,
    probe: true,
    sel: true,
    scroll: true,
    focus: true,
    open: true,
  });
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a task that moves group keeps its card; one that leaves is removed; headings and counts follow", async () => {
  const p = await open();
  await p.push();
  await p.page.evaluate(() => {
    (window as any).__card = document.getElementById("t-write-docs");
  });
  const m = structuredClone(p.model());
  m.tasks.find((t) => t.id === "write-docs")!.state = "parked";
  m.tasks = m.tasks.filter((t) => t.id !== "await-key");
  await p.push(m);
  const s = await p.page.evaluate(() => ({
    same: document.getElementById("t-write-docs") === (window as any).__card,
    in: document.getElementById("t-write-docs")!.closest(".grp")!.id,
    gone: !document.getElementById("t-await-key"),
    parked: document.querySelector("#g-parked h3")!.textContent,
    groups: [...document.querySelectorAll("#live .grp")].map((g) => g.id),
  }));
  assert.equal(s.same, true);
  assert.equal(s.in, "g-parked");
  assert.equal(s.gone, true);
  assert.match(s.parked!, /Parked \(2\)/);
  assert.ok(!s.groups.includes("g-next") && !s.groups.includes("g-blocked"), "an empty group is not shown");
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a tab holds the six tasks last opened, the oldest is emptied, and the deck is told which", async () => {
  const p = await open({ m: crowd() });
  await p.push();
  for (let i = 0; i < 8; i++) await p.openCard(`done-${i}`);
  assert.deepEqual((await p.holding()).sort(), ["done-2", "done-3", "done-4", "done-5", "done-6", "done-7"]);
  const want = [...(await p.last())].reverse().find((m) => m.t === "want");
  assert.deepEqual(want.want, ["done-7", "done-6", "done-5", "done-4", "done-3", "done-2"]);
  assert.equal(await p.page.evaluate(() => (document.getElementById("lz-done-0") as HTMLDetailsElement).open), false);
  // opening an emptied one again brings it back open, with its inside
  await p.openCard("done-0");
  assert.ok(await p.page.evaluate(() => (document.getElementById("lz-done-0") as HTMLDetailsElement).open));
  assert.match((await text(p.page, "#lz-done-0 .lzb"))!, /Card text of done 0/);
  // a held card's inside follows its own change
  const m = structuredClone(p.model());
  m.tasks.find((t) => t.id === "done-0")!.card = "Card text rewritten";
  await p.push(m);
  assert.match((await text(p.page, "#lz-done-0 .lzb"))!, /rewritten/);
  assert.ok(await p.page.evaluate(() => (document.getElementById("lz-done-0") as HTMLDetailsElement).open));
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a task taken in before its inside arrives says it is loading", async () => {
  const p = await open({ m: crowd() });
  await p.push();
  await p.page.evaluate(() => {
    (document.querySelector("#t-done-3 details > summary") as HTMLElement).click();
  });
  assert.equal(await text(p.page, "#lz-done-3 .lzb"), "Loading…");
  await p.answer();
  assert.match((await text(p.page, "#lz-done-3 .lzb"))!, /Card text of done 3/);
  await p.page.close();
});

test("focus view holds the selected task and opens it; a sidebar click takes a task in", async () => {
  const p = await open({ m: crowd() });
  await p.push();
  await p.page.evaluate(() => {
    (document.querySelector('#tn-fl .tn-a[data-t="t-done-4"]') as HTMLElement).click();
  });
  await p.answer();
  assert.ok((await p.holding()).includes("done-4"));
  await p.page.evaluate(() => (document.querySelector(".tn-fx") as HTMLElement).click());
  await p.answer();
  const s = await p.page.evaluate(() => ({
    focus: document.body.classList.contains("tn-focus"),
    shown: [...document.querySelectorAll("#live article.task")].filter((a) => a.getClientRects().length).map((a) => a.id),
    open: (document.getElementById("lz-done-4") as HTMLDetailsElement).open,
  }));
  assert.deepEqual(s, { focus: true, shown: ["t-done-4"], open: true });
  // six other tasks opened elsewhere do not drop the focused one
  for (let i = 5; i < 12; i++) await p.openCard(`done-${i}`);
  assert.ok((await p.holding()).includes("done-4"));
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a lost socket says Reconnecting over the list, then asks from its number; a missed change asks for everything", async () => {
  const p = await open({ clock: true });
  await p.push();
  const seq = p.feed.seq;
  await p.drop();
  assert.equal(await p.page.evaluate(() => (document.getElementById("fd-conn") as HTMLElement).hidden), false);
  assert.match((await text(p.page, "#fd-conn"))!, /Reconnecting/);
  assert.equal(await p.page.evaluate(() => document.querySelectorAll("#live article.task").length), 10, "the list stays");
  await p.page.clock.runFor(1000);
  assert.equal(await p.page.evaluate(() => (window as any).__socks.length), 2);
  await p.connect();
  assert.equal(await p.page.evaluate(() => (document.getElementById("fd-conn") as HTMLElement).hidden), true);
  const hello = (await p.last())[0];
  assert.equal(hello.t, "hello");
  assert.equal(hello.seq, seq);
  assert.equal(hello.epoch, p.feed.epoch);
  assert.deepEqual(Object.keys(hello.have), ["pick-db"], "it names what it holds, so only what moved is sent");
  // a delta that starts after what the page has: ask for the whole index again
  await p.raw({ t: "delta", epoch: p.feed.epoch, from: seq + 5, seq: seq + 6, at: "2026-10-21T10:20:00Z" });
  const again = (await p.last()).at(-1);
  assert.deepEqual([again.t, again.epoch, again.seq], ["hello", "", 0]);
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("silence is told apart from quiet: a beat keeps the page current, 70 s without one warns and reconnects", async () => {
  const p = await open({ clock: true });
  await p.push();
  const stale = () => p.page.evaluate(() => (document.getElementById("fd-stale") as HTMLElement).hidden);
  for (let i = 0; i < 6; i++) {
    await p.page.clock.runFor(20_000);
    await p.raw({ t: "beat", seq: p.feed.seq });
  }
  assert.equal(await stale(), true);
  assert.equal(await p.page.evaluate(() => (window as any).__socks.length), 1);
  await p.page.clock.runFor(76_000);
  assert.equal(await stale(), false);
  assert.equal(await text(p.page, "#fd-stale"), STALE_TEXT);
  assert.ok((await p.page.evaluate(() => (window as any).__socks.length)) > 1, "a silent socket is replaced");
  assert.match((await p.page.evaluate(() => (window as any).__meta.at(-1).title))!, /^⚠ /);
  await p.page.close();
});

test("clocks run in the browser: a running agent's elapsed time moves with no message", async () => {
  const p = await open({ clock: true });
  await p.push();
  const so = () => p.page.evaluate(() => document.querySelector("#live [data-so]")?.textContent ?? "");
  const first = await so();
  assert.match(first, /so far$/);
  await p.page.clock.runFor(10 * 60_000);
  assert.notEqual(await so(), first);
  await p.page.close();
});

test("read marks: marking moves the card, is sent to the deck, and holds through an update; stored marks apply", async () => {
  const p = await open({ m: crowd(2) });
  await p.push();
  const unread = () => p.page.evaluate(() => [...document.querySelectorAll("#g-doneu article.task")].map((a) => a.id));
  const before = await unread();
  assert.ok(before.includes("t-done-0"));
  await p.page.evaluate(() => (document.querySelector("#t-done-0 button.mr") as HTMLElement).click());
  assert.ok(!(await unread()).includes("t-done-0"));
  await p.page.waitForTimeout(600);
  const marks = (await p.last()).find((m) => m.t === "marks");
  assert.ok(marks.r["t-done-0"]);
  const m = structuredClone(p.model());
  m.tasks.find((t) => t.id === "done-1")!.title = "moved";
  await p.push(m);
  assert.ok(!(await unread()).includes("t-done-0"));
  // another browser's mark arrives with a delta
  p.setUi({ o: {}, r: { "t-done-1": (await p.page.evaluate(() => document.getElementById("t-done-1")!.getAttribute("data-h")))! } });
  await p.push(m);
  assert.ok(!(await unread()).includes("t-done-1"));
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("a pick shows as sending, goes through Lavish, survives an update; outside Lavish it says so", async () => {
  const p = await open();
  await p.push();
  const options = () =>
    p.page.evaluate(() => {
      const box = document.querySelector(".opts")!;
      return {
        buttons: [...box.querySelectorAll("button.opt")].map((b) => [(b as HTMLButtonElement).disabled, b.getAttribute("aria-pressed")]),
        line: box.querySelector(".pickline")!.textContent,
      };
    });
  const m = structuredClone(p.model());
  const t = m.tasks.find((x) => x.id === "pick-db")!;
  t.asks[0].options = ["A", "B"];
  await p.push(m);
  await p.page.evaluate(() => (document.querySelectorAll("#t-pick-db button.opt")[1] as HTMLElement).click());
  const picked = {
    buttons: [
      [true, "false"],
      [false, "true"],
    ],
    line: "You picked B · sending…",
  };
  assert.deepEqual(await options(), picked);
  const q = await p.page.evaluate(() => ({ queued: (window as any).__queued, sent: (window as any).__sent }));
  assert.equal(q.sent, 1);
  assert.deepEqual(q.queued[0][1], {
    tag: "choice",
    text: `${t.title}: B`,
    element: "t-pick-db",
    queueKey: `ask-pick-db-${t.asks[0].id}`,
    data: { kind: "ask-choice", task: "pick-db", ask: t.asks[0].id, option: "B" },
  });
  const m2 = structuredClone(m);
  m2.tasks.find((x) => x.id === "pick-db")!.title = "Pick, moved";
  await p.push(m2);
  assert.deepEqual(await options(), picked);
  await p.page.evaluate(() => {
    delete (window as any).lavish;
  });
  const m3 = structuredClone(m2);
  const t3 = m3.tasks.find((x) => x.id === "pick-db")!;
  t3.asks[0] = { ...t3.asks[0], id: "a9", options: ["C", "D"] };
  await p.push(m3);
  await p.page.evaluate(() => (document.querySelector("#t-pick-db button.opt") as HTMLElement).click());
  assert.equal((await options()).line, "open this page in Lavish to answer");
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("the banner and the comment trails arrive with the data, escaped", async () => {
  const p = await open();
  await p.push(p.model(), { banner: { kind: "plugin-down", text: "Plugin <down>" } });
  assert.equal(await text(p.page, '[data-slot="banner"] .banner.b-bad'), "Plugin <down>");
  const m = structuredClone(p.model());
  m.comments = [{ id: "p1", at: "2026-10-21T10:12:00Z", target: "page", text: "page note <b>", delivered: true, answered: false }];
  await p.push(m);
  assert.equal(await text(p.page, '[data-slot="banner"] .banner'), null);
  assert.match((await text(p.page, '[data-trail-slot="page"]'))!, /page note <b>/);
  await p.page.close();
});

test("the browser tab: the count and the new dot; the dot clears after 3 s of looking and is told to the deck", async () => {
  const seen = { at: "2026-10-21T09:00:00.000Z", keys: { "t-pick-db": "00000000" } };
  const p = await open({ clock: true, ui: { o: {}, r: {}, s: seen } });
  await p.push();
  const title = () => p.page.evaluate(() => (window as any).__meta.at(-1)?.title as string);
  assert.match(await title(), /^\(1\) \* /);
  assert.match((await text(p.page, "#fd-new"))!, /\[id="t-pick-db"\] \.ttl::after/);
  await p.page.clock.runFor(3200);
  const sent = (await p.last()).find((m) => m.t === "marks" && m.s);
  assert.ok(sent.s.keys["t-pick-db"] && sent.s.keys["t-pick-db"] !== "00000000");
  assert.match(await title(), /^\(1\) [^*]/);
  assert.equal(await text(p.page, "#fd-new"), "");
  await p.page.close();
});

test("a navigator choice and the held tasks survive Lavish reloading the page", async () => {
  const first = await open({ m: crowd() });
  await first.push();
  await first.openCard("done-5");
  await first.page.evaluate(() => (window as any).__fdPref("tn-exp", 0));
  const name = await first.page.evaluate(() => window.name);
  await first.page.close();
  const again = await open({ m: crowd(), name });
  assert.equal(await again.page.evaluate(() => (window as any).__fdPref("tn-exp")), 0);
  assert.deepEqual((await again.last())[0].want, ["done-5"]);
  await again.push();
  assert.ok(await again.page.evaluate(() => (document.getElementById("lz-done-5") as HTMLDetailsElement).open));
  await again.page.close();
});

test("a fold the captain never touched follows the card: shut when it leaves Needs you, open again when it returns; a choice is kept", async () => {
  const canvas: CanvasData = {
    status: "ok",
    css: ".acv{}",
    cards: { "ag-pick": `<div class="acv"><article class="canvas"><p>THE CREW CANVAS</p></article></div>` },
    summaries: { "ag-pick": summary("ag-pick", { bluf: "Which one?" }) },
  };
  const p = await open({ render: { canvas } });
  const fold = () => p.page.evaluate(() => (document.getElementById("cvd-ag-pick") as HTMLDetailsElement).open);
  await p.push();
  assert.equal(await fold(), true, "in Needs you the whole canvas is open");
  await p.page.evaluate(() => (window as any).__fdOpen("t-pick-db")); // among the tasks last opened: held wherever it goes
  await p.answer();
  const away = structuredClone(p.model());
  away.tasks.find((t) => t.id === "pick-db")!.asks = [];
  const back = structuredClone(model);
  await p.push(away);
  await p.page.waitForTimeout(100);
  assert.equal(await fold(), false);
  await p.push(back);
  await p.page.waitForTimeout(100);
  assert.equal(await fold(), true, "what the page itself shut is not a choice");
  // the captain shuts it (by keyboard): kept through the moves
  await p.page.evaluate(() => (document.querySelector("#cvd-ag-pick > summary") as HTMLElement).focus());
  await p.page.keyboard.press("Enter");
  await p.page.waitForTimeout(100);
  assert.equal(await fold(), false);
  await p.push(away);
  await p.push(back);
  await p.page.waitForTimeout(100);
  assert.equal(await fold(), false);
  await p.page.click("#cvd-ag-pick > summary");
  await p.push(away);
  await p.page.waitForTimeout(100);
  assert.equal(await fold(), true, "opened by hand it stays open in any group");
  assert.deepEqual(p.errors, []);
  await p.page.close();
});

test("after a reload, a fold left open on a task no longer held stays shut and empty, as in the tab before", async () => {
  const first = await open({ m: crowd() });
  await first.push();
  for (let i = 0; i < 8; i++) await first.openCard(`done-${i}`);
  const shut = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("#live article.task details")]
        .filter((d) => (d as HTMLDetailsElement).open)
        .map((d) => d.id)
        .sort(),
    );
  const before = await shut(first.page);
  assert.ok(!before.includes("lz-done-0"));
  const name = await first.page.evaluate(() => window.name);
  await first.page.close();
  const again = await open({ m: crowd(), name });
  await again.push();
  assert.deepEqual(await shut(again.page), before);
  assert.deepEqual(again.errors, []);
  await again.page.close();
});
