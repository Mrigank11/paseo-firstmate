// The feed numbers real changes and answers "what moved since N": a tab that missed any number of updates gets them in one
// message, only the changed tasks travel, and a repeat of the same data moves nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Feed } from "../server/feed.ts";
import type { Card, ProjectView } from "../server/view.ts";
import type { UiState } from "../server/marks.ts";

const card = (id: string, title = id): Card => ({ id, group: "running", failed: false, title, lite: false });
const view = (titles: Record<string, string>, body: Record<string, string> = {}, over: Partial<ProjectView> = {}): ProjectView => ({
  globals: { banner: null, busy: 0, canvasDown: false, attention: { n: 0, title: "Demo" }, trails: {} },
  groups: [{ k: "running", label: "Running", ids: Object.keys(titles) }],
  cards: Object.fromEntries(Object.entries(titles).map(([id, t]) => [id, card(id, t)])),
  bodies: Object.fromEntries(Object.keys(titles).map((id) => [id, { slots: { canvas: body[id] ?? "x" }, css: "" }])),
  css: ".c{}",
  ...over,
});
const ui = (o: Record<string, number> = {}, r: Record<string, string> = {}): UiState => ({ o, r });
const NOW = new Date("2026-11-27T10:00:00Z");

test("a first ask gets a snapshot; the same data again moves nothing", () => {
  const f = new Feed();
  assert.equal(f.since(0), null, "nothing published yet");
  assert.equal(f.update(view({ a: "A", b: "B" }), ui(), NOW), true);
  const snap = f.since(0)!;
  assert.equal(snap.t, "snap");
  assert.deepEqual(Object.keys((snap as any).cards), ["a", "b"]);
  assert.equal((snap as any).css, ".c{}");
  const seq = f.seq;
  assert.equal(f.update(view({ a: "A", b: "B" }), ui(), new Date("2026-11-27T12:00:00Z")), false);
  assert.equal(f.seq, seq);
  assert.equal(f.since(seq), null);
});

test("a delta carries only what moved since that number, however many updates it spans", () => {
  const f = new Feed();
  f.update(view({ a: "A", b: "B", c: "C" }), ui(), NOW);
  const from = f.seq;
  f.update(view({ a: "A1", b: "B", c: "C" }), ui(), NOW);
  f.update(view({ a: "A2", b: "B", c: "C" }), ui(), NOW);
  const d = f.since(from) as any;
  assert.equal(d.t, "delta");
  assert.equal(d.from, from);
  assert.equal(d.seq, f.seq);
  assert.deepEqual(Object.keys(d.cards), ["a"]);
  assert.equal(d.cards.a.title, "A2");
  for (const k of ["globals", "groups", "css", "ui", "gone"]) assert.equal(d[k], undefined, k);
});

test("a task that left is in gone; one that came back is a card again; moved groups travel", () => {
  const f = new Feed();
  f.update(view({ a: "A", b: "B" }), ui(), NOW);
  const from = f.seq;
  f.update(view({ a: "A" }), ui(), NOW);
  const d = f.since(from) as any;
  assert.deepEqual(d.gone, ["b"]);
  assert.deepEqual(d.groups[0].ids, ["a"]);
  assert.equal(f.body("b"), undefined);
  f.update(view({ a: "A", b: "B" }), ui(), NOW);
  const back = f.since(from) as any;
  assert.equal(back.gone, undefined);
  assert.ok(back.cards.b);
});

test("a body that changed moves its hash but no card; one that did not keeps its hash", () => {
  const f = new Feed();
  f.update(view({ a: "A", b: "B" }, { a: "1", b: "1" }), ui(), NOW);
  const from = f.seq,
    a = f.body("a")!.hash,
    b = f.body("b")!.hash;
  assert.equal(f.update(view({ a: "A", b: "B" }, { a: "2", b: "1" }), ui(), NOW), true);
  assert.notEqual(f.body("a")!.hash, a);
  assert.equal(f.body("b")!.hash, b);
  const d = f.since(from) as any;
  assert.equal(d?.cards, undefined);
});

test("ui marks travel as the changed keys only", () => {
  const f = new Feed();
  f.update(view({ a: "A" }), ui({ x: 1, y: 0 }, { "t-a": "aa" }), NOW);
  const from = f.seq;
  f.update(view({ a: "A" }), ui({ x: 1, y: 1 }, { "t-a": "aa" }), new Date("2026-11-27T11:00:00Z"));
  assert.deepEqual((f.since(from) as any).ui, { o: { y: 1 }, r: {} });
  assert.equal((f.since(from) as any).at, NOW.toISOString(), "a mark is not a change of what the page shows");
});

test("a number from the future or from before this feed existed gets a snapshot", () => {
  const f = new Feed();
  f.update(view({ a: "A" }), ui(), NOW);
  assert.equal(f.since(f.seq + 5)!.t, "snap");
  assert.notEqual(new Feed().epoch, f.epoch, "a restarted deck is another epoch");
});
