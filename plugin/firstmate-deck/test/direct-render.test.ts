process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProject } from "../server/state.ts";
import { renderProject } from "../server/render.ts";
import { clickedPick } from "../server/canvas-view.ts";
import { summary } from "./fake-canvas.ts";
import { drawn } from "./bodies.ts";
import type { CanvasData } from "../server/canvas-port.ts";

const NOW = new Date("2026-10-24T12:00:00Z");
const agent = { status: "running" as const, stepCount: 3, recent: [], createdAt: "2026-10-24T11:00:00Z", updatedAt: "2026-10-24T11:59:00Z" };
function project(tasks: object[], inbox: object[] = []) {
  const root = mkdtempSync(join(tmpdir(), "deck-dr-"));
  const pdir = join(root, "state", "projects", "demo");
  mkdirSync(pdir, { recursive: true });
  writeFileSync(join(pdir, "project.json"), JSON.stringify({ title: "Demo", sections: [] }));
  writeFileSync(join(root, "state", "fleet.json"), JSON.stringify({ version: 2, tasks }));
  if (inbox.length) writeFileSync(join(pdir, "inbox.jsonl"), inbox.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return loadProject(root, "demo");
}
const T = { id: "t1", intent: "build the api", title: "Build the API", state: "active", since: "2026-10-24T10:00:00Z", project: "demo", shape: "ship" };
const live = [{ id: "ag-1", status: "running", archived: false, createdAt: "2026-10-24T11:00:00Z" }];
const ask = { question: "Which plan?", blocking: true, options: [{ value: "A", label: "Plan A" }, { value: "B", label: "Plan B" }] };
const canvas = (): CanvasData => ({ status: "ok", css: "", summaries: { "ag-1": summary("ag-1", { openAsks: [{ id: "q1", ...ask }] }) }, cards: {} });
const html = (m: ReturnType<typeof project>, o: { labeled?: any; canvas?: CanvasData } = {}) => {
  const r = renderProject(m, { "ag-1": agent }, { now: NOW, paseoAgentUrl: (id) => `http://paseo.test/agent/${id}`, tickSeconds: 20, labeled: { t1: o.labeled ?? live }, canvas: o.canvas });
  return drawn(r);
};

test("a crew's canvas question: the tag says crew, Shift says first mate", () => {
  const out = html(project([T]), { canvas: canvas() });
  assert.match(out, /<div class="opts" data-key="[^"]*" data-to="crew" data-alt="fm">/);
  assert.match(out, /<span class="rt rt-crew"[^>]*><span class="rt-n">→ crew<\/span><span class="rt-s">→ first mate · Shift<\/span><\/span>/);
});

test("a first-mate ask: the tag says first mate, Shift says crew", () => {
  const t = { ...T, asks: [{ id: "a1", text: "Merge it?", options: ["Yes", "No"], since: "2026-10-24T10:00:00Z" }] };
  const out = html(project([t]), {});
  assert.match(out, /data-to="fm" data-alt="crew"/);
  assert.match(out, /<span class="rt-n">→ first mate<\/span><span class="rt-s">→ crew · Shift<\/span>/);
});

test("crew gone or permission pending: first mate, the reason in words, nothing to flip", () => {
  const gone = html(project([T]), { canvas: canvas(), labeled: [{ ...live[0], archived: true }] });
  assert.match(gone, /data-to="fm"(?! data-alt)/);
  assert.match(gone, /<span class="rt rt-fm"[^>]*><span class="rt-n">→ first mate · crew gone<\/span><\/span>/);
  const perm = html(project([T]), { canvas: canvas(), labeled: [{ ...live[0], pendingPermissions: 1 }] });
  assert.match(perm, /→ first mate · permission pending/);
});

test("the line under the card says where a comment goes and how to flip it", () => {
  const out = html(project([T]), { canvas: canvas() });
  assert.match(out, /<div class="cm">Comments here → <span class="rt rt-fm"><span class="rt-n">first mate<\/span><\/span> · start with <b>@crew<\/b> to send to the crew<\/div>/);
  const gone = html(project([T]), { canvas: canvas(), labeled: [{ ...live[0], archived: true }] });
  assert.match(gone, /<div class="cm">Comments here → .*first mate.* · crew gone<\/div>/);
});

test("the chip: crew has it for a comment that went straight to the crew", () => {
  const c = { id: "c-1", at: "2026-10-24T11:30:00Z", target: "t-t1", text: "also cover iPad", prompt: {}, delivered: true, answered: true, route: "crew" };
  const out = html(project([T], [c]), { canvas: canvas() });
  assert.match(out, /<span class="st st-crew">crew has it<\/span>/);
  const sending = html(project([T], [{ ...c, delivered: false, answered: false }]), { canvas: canvas() });
  assert.match(sending, /st-send/);
});

test("a pick that went straight to the crew is not a pick waiting for the first mate", () => {
  const base = { id: "c-1", at: "2026-10-24T11:30:00Z", target: "t-t1#c-q1", text: "Picked: A", choice: { ask: "c-q1", option: "A" }, delivered: true, answered: false };
  assert.equal(clickedPick("t1", "q1", [base]), "A");
  assert.equal(clickedPick("t1", "q1", [{ ...base, route: "crew" }]), undefined);
});

test("a card says whether its crew can take a comment, for the pop-up's switch", () => {
  assert.match(html(project([T]), { canvas: canvas() }), /<article class="task[^"]*" id="t-t1" data-crew="ok">/);
  assert.match(html(project([T]), { canvas: canvas(), labeled: [{ ...live[0], archived: true }] }), /id="t-t1" data-crew-off="crew gone">/);
  assert.match(html(project([T]), { canvas: canvas(), labeled: [{ ...live[0], pendingPermissions: 1 }] }), /data-crew-off="permission pending"/);
});
