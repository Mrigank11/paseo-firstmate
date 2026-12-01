// The data the deck sends: a finished card's inside is not in the card, nothing in it moves with the clock, and a canvas
// that only ticked is the same card, so nothing is sent for it.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProject } from "../server/state.ts";
import { renderProject } from "../server/render.ts";
import type { CanvasData } from "../server/canvas-port.ts";
import { summary } from "./fake-canvas.ts";
import { drawn } from "./bodies.ts";
import { steadyCard } from "../server/view.ts";

const NOW = new Date("2026-10-24T12:00:00Z");
const opts = {
  now: NOW,
  paseoAgentUrl: (id: string) => `http://paseo.test/agent/${id}`,
  tickSeconds: 20,
  labeled: { t1: [{ id: "ag-1", status: "running", archived: false, createdAt: "2026-10-24T11:00:00Z" }] },
};
const agents = {
  "ag-1": { status: "running" as const, stepCount: 3, recent: ["ran npm test"], createdAt: "2026-10-24T11:00:00Z", updatedAt: "2026-10-24T11:59:00Z" },
};

function project() {
  const root = mkdtempSync(join(tmpdir(), "deck-view-"));
  const pdir = join(root, "state", "projects", "demo");
  mkdirSync(pdir, { recursive: true });
  writeFileSync(join(pdir, "project.json"), JSON.stringify({ title: "Demo", sections: [] }));
  const t = (id: string, over: object = {}) => ({
    id,
    intent: `do ${id}`,
    title: id,
    state: "active",
    since: "2026-10-24T10:00:00Z",
    project: "demo",
    shape: "ship",
    ...over,
  });
  writeFileSync(
    join(root, "state", "fleet.json"),
    JSON.stringify({ version: 2, tasks: [t("t1"), t("old", { state: "done", notes: "NOTES OF A FINISHED TASK" })] }),
  );
  return loadProject(root, "demo");
}
/** An agent-canvas card as it comes at one moment: revision, "N s ago" and tool-call count tick; `body` is its content. */
const card = (rev: number, s: number, body = "Tests green") =>
  `<div class="acv" data-rev="${rev}"><article class="canvas"><div class="statusline"><div class="l1"><span class="badge run">Working</span></div><details class="nowd" data-k="now"><summary class="now idle"><span class="nt"><span class="nl">Last: Ran a step</span></span><span class="el idle">${s}s ago</span></summary></details><div class="meta l2"><span>active ${s}s ago</span><span class="sep"> · </span><span>canvas updated ${s}s ago</span><span class="sep"> · </span><span>${rev} tool calls since</span></div></div><p>${body}</p></article></div>`;
const data = (html: string, flag = 3, rev = 1): CanvasData => ({
  status: "ok",
  css: ".acv{}",
  cards: { "ag-1": html },
  summaries: {
    "ag-1": summary("ag-1", {
      rev,
      updatedAt: 1000 + rev,
      verdict: {
        label: "Stale",
        flags: [{ signal: "stale", text: `May be stale: ${flag} tool calls and ${flag} min since the last update.` }],
        needsYou: false,
      },
    }),
  },
});

test("a finished card travels as its header; its inside is its body", () => {
  const { view } = renderProject(project(), agents, opts);
  assert.equal(view.cards.old.lite, true);
  assert.ok(!JSON.stringify(view.cards.old).includes("NOTES OF A FINISHED TASK"));
  assert.ok(view.bodies.old.slots.main.includes("NOTES OF A FINISHED TASK"));
});

test("a running card's canvas is in its body, not in the card", () => {
  const { view } = renderProject(project(), agents, { ...opts, canvas: data(card(1, 5, "THE FULL CANVAS")) });
  assert.ok(!JSON.stringify(view.cards.t1).includes("THE FULL CANVAS"));
  assert.ok(view.bodies.t1.slots.canvas.includes("THE FULL CANVAS"));
  assert.equal(view.css, ".acv{}");
});

test("the same data two hours later is the same view", () => {
  const m = project();
  const a = renderProject(m, agents, { ...opts, canvas: data(card(1, 5)) }).view;
  const b = renderProject(m, agents, { ...opts, canvas: data(card(1, 5)), now: new Date(NOW.getTime() + 2 * 3600_000 + 13_000) }).view;
  assert.deepEqual(b, a);
});

test("a canvas that only ticked is the same card and the same body", () => {
  const m = project();
  const a = renderProject(m, agents, { ...opts, canvas: data(card(1, 5), 3, 1) }).view;
  const b = renderProject(m, agents, { ...opts, canvas: data(card(9, 93), 41, 9) }).view;
  assert.deepEqual(b.cards, a.cards);
  assert.deepEqual(b.bodies, a.bodies);
  const c = renderProject(m, agents, { ...opts, canvas: data(card(10, 1, "Merged"), 41, 10) }).view;
  assert.deepEqual(c.cards, a.cards);
  assert.notDeepEqual(c.bodies.t1, a.bodies.t1);
});

/** The run line of a real agent-canvas card that waits: a lead, ticking facts, a finished job, a flag with running counts. */
const waiting = (min: number, calls: number) =>
  `<div class="statusline"><div class="now job err"><span class="nt"><span class="nl">Ran the tests</span></span><span class="el err">exit 1 · ${min}m ago</span></div><div class="now job run"><span class="el run">≥ ${min}m ${calls}s</span></div><div class="meta l2"><b class="c-hot">Waiting for your answer</b><span class="sep"> · </span><span class="c-run">in a long step · ${min}m</span><span class="sep"> · </span><span>active ${min}m ago</span><span class="sep"> · </span><span>${calls} tool calls since</span></div><div class="flag warn"><span class="gc warn">!</span><span>May be stale: ${calls} tool calls and ${min} min since the last update.</span></div><div class="flag warn"><span class="gc warn">!</span><span>In a long step: Bash has been running ${min} min, so the canvas cannot be updated until it ends.</span></div></div>`;

test("only the clock's words leave a canvas: the waiting line, the exit code and the flags stay, and do not move", () => {
  const a = steadyCard(waiting(3, 11)),
    b = steadyCard(waiting(47, 29));
  assert.equal(b, a);
  assert.match(a, /Waiting for your answer/);
  assert.match(a, /<span class="el err">exit 1<\/span>/);
  assert.match(a, /May be stale: no canvas update for a while\./);
  assert.match(a, /Bash has been running for a while, so the canvas/);
  assert.ok(!/\d+m ago|tool calls since|active \d/.test(a), a);
});

test("the browser draws a held card with its inside, and one not held with its folds shut and empty", () => {
  const r = renderProject(project(), agents, { ...opts, canvas: data(card(1, 5, "THE FULL CANVAS")) });
  assert.match(drawn(r), /THE FULL CANVAS/);
  assert.match(drawn(r), /NOTES OF A FINISHED TASK/);
  const bare = drawn(r, { held: false });
  assert.ok(!bare.includes("THE FULL CANVAS") && !bare.includes("NOTES OF A FINISHED TASK"));
  assert.match(bare, /<details class="cnotes cv-d" id="cvd-ag-1"><summary>Full canvas<\/summary><\/details>/);
  assert.match(bare, /<details class="lz" id="lz-old"><summary>Show card<\/summary><div class="lzb"><\/div><\/details>/);
});

test("a held card whose body has not arrived says it is loading", () => {
  const r = renderProject(project(), agents, { ...opts, canvas: data(card(1, 5)) });
  assert.match(drawn(r, { body: false }), /<div class="m fd-wait">Loading…<\/div>/);
});
