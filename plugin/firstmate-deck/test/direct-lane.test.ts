import { test } from "node:test";
import assert from "node:assert/strict";
import { deliverToCrew, planEntry, type LaneDeps } from "../server/direct-lane.ts";
import { newEntries, parseChoice } from "../server/relay.ts";
import type { InboxEntry } from "../server/store.ts";

function rig(o: { crew?: LaneDeps["crewOf"] extends (t: string) => infer R ? R : never; failSend?: boolean } = {}) {
  const sent: [string, string][] = [], picks: [string, string, string][] = [];
  const d: LaneDeps = {
    crewOf: (t) => (t === "x" ? ("crew" in o ? o.crew : { id: "ag-1", state: { ok: true } }) : undefined),
    send: async (id, text) => { if (o.failSend) throw new Error("daemon down"); sent.push([id, text]); },
    deliverPick: async (id, ask, value) => { if (o.failSend) throw new Error("canvas down"); picks.push([id, ask, value]); },
    titleOf: () => "Deck x",
  };
  return { d, sent, picks };
}
const comment = (text: string, target = "t-x"): InboxEntry => newEntries("p", [{ prompt: text, selector: "body" }], { tasks: ["x"] }).map((e) => ({ ...e, target }))[0];
const pick = (ask: string, shift = false): InboxEntry => {
  const data = { kind: "ask-choice", task: "x", ask, option: "A", ...(shift ? { shift: true } : {}) };
  const [e] = newEntries("p", [{ prompt: `Picked: A\n\nContext data:\n${JSON.stringify(data)}`, selector: "x" }], { tasks: ["x"] }, new Date(), () => ({ text: "Which?", options: ["A", "B"] }));
  return e;
};

test("parseChoice and newEntries carry the Shift state of the click", () => {
  const e = pick("c-q1", true);
  assert.equal(e.shift, true);
  assert.equal(pick("c-q1").shift, undefined);
  assert.equal(parseChoice({ prompt: `x\n\nContext data:\n${JSON.stringify({ kind: "ask-choice", task: "x", ask: "a1", option: "A", shift: true })}` } as any)?.shift, true);
});

test("canvas pick goes to the crew by default and to the first mate with Shift", () => {
  const { d } = rig();
  assert.equal(planEntry(pick("c-q1"), d).route, "crew");
  assert.equal(planEntry(pick("c-q1", true), d).route, undefined);
  assert.equal(planEntry(pick("a1"), d).route, undefined);
  assert.equal(planEntry(pick("a1", true), d).route, "crew");
});

test("comments: @crew routes to the crew with the prefix stripped; @fm is stripped and stays with the first mate", () => {
  const { d } = rig();
  const c = planEntry(comment("@crew also cover the iPad flow"), d);
  assert.equal(c.route, "crew"); assert.equal(c.text, "also cover the iPad flow");
  const f = planEntry(comment("@fm plan a cleanup"), d);
  assert.equal(f.route, undefined); assert.equal(f.text, "plan a cleanup");
  const p = planEntry(comment("plain"), d);
  assert.equal(p.route, undefined); assert.equal(p.text, "plain"); assert.equal(p.routeNote, undefined);
  // a comment on a task's ask counts as a comment on the task
  assert.equal(planEntry(comment("@crew hi", "t-x#a1"), d).route, "crew");
});

test("page-level comments always go to the first mate, with a note when they asked for the crew", () => {
  const { d } = rig();
  const e = planEntry(comment("@crew hi", "page"), d);
  assert.equal(e.route, undefined);
  assert.equal(e.routeNote, "a page comment has no crew");
  assert.equal(planEntry(comment("hi", "page"), d).routeNote, undefined);
});

test("a crew that cannot take it: first mate, with the reason; Shift does nothing", () => {
  const gone = rig({ crew: undefined });
  const e = planEntry(pick("c-q1"), gone.d);
  assert.equal(e.route, undefined); assert.equal(e.routeNote, "crew gone");
  assert.equal(planEntry(comment("@crew hi"), gone.d).routeNote, "crew gone");
  assert.equal(planEntry(comment("hi"), gone.d).routeNote, undefined);
  const perm = rig({ crew: { id: "ag-1", state: { ok: false, why: "permission pending" } } });
  assert.equal(planEntry(pick("a1", true), perm.d).routeNote, "permission pending");
});

test("a stale click is never routed", () => {
  const { d } = rig();
  const e = { ...pick("c-q1"), stale: true };
  assert.deepEqual(planEntry(e, d), e);
});

test("deliverToCrew: canvas pick through agent-canvas, anything else as a steer", async () => {
  const { d, sent, picks } = rig();
  assert.deepEqual(await deliverToCrew(planEntry(pick("c-q1"), d), d), { ok: true });
  assert.deepEqual(picks, [["ag-1", "q1", "A"]]);
  assert.deepEqual(await deliverToCrew(planEntry(comment("@crew hi there"), d), d), { ok: true });
  assert.match(sent[0][1], /Captain comment on your card · x/);
  assert.deepEqual(await deliverToCrew(planEntry(pick("a1", true), d), d), { ok: true });
  assert.match(sent[1][1], /Captain pick on your card/);
  assert.match(sent[1][1], /Which\?/);
});

test("deliverToCrew: a failed send, or a crew that went away since, comes back as a reason (the caller falls back)", async () => {
  const bad = rig({ failSend: true });
  assert.deepEqual(await deliverToCrew(planEntry(pick("c-q1"), bad.d), bad.d), { ok: false, why: "the crew did not take it (canvas down)" });
  assert.deepEqual(await deliverToCrew(planEntry(comment("@crew hi"), bad.d), bad.d), { ok: false, why: "the crew did not take it (daemon down)" });
  const e = planEntry(comment("@crew hi"), rig().d);
  const gone = rig({ crew: undefined });
  assert.deepEqual(await deliverToCrew(e, gone.d), { ok: false, why: "crew gone" });
});

test("deliverCanvasPick: posts the key and the pick; a refusal throws", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { deliverCanvasPick } = await import("../server/direct-lane.ts");
  const dir = mkdtempSync(join((await import("node:os")).tmpdir(), "lane-"));
  writeFileSync(join(dir, "relay.key"), "k1\n");
  const calls: any[] = [];
  const ok = (async (url: string, init: any) => { calls.push([url, init]); return { ok: true, status: 200, text: async () => '{"ok":true}' }; }) as any;
  await deliverCanvasPick("http://127.0.0.1:6791/", join(dir, "relay.key"), "ag-1", "q1", "A", ok);
  assert.equal(calls[0][0], "http://127.0.0.1:6791/api/fm/deliver");
  assert.equal(calls[0][1].headers["x-canvas-key"], "k1");
  assert.deepEqual(JSON.parse(calls[0][1].body), { agentId: "ag-1", askId: "q1", value: "A" });
  const no = (async () => ({ ok: false, status: 404, text: async () => '{"error":"no such ask"}' })) as any;
  await assert.rejects(deliverCanvasPick("http://x", join(dir, "relay.key"), "ag-1", "q1", "A", no), /no such ask/);
  await assert.rejects(deliverCanvasPick("http://x", join(dir, "missing.key"), "ag-1", "q1", "A", ok), /ENOENT/);
});

test("an unstamped comment on a crew canvas question goes to the crew; on an ask or the card, to the first mate", () => {
  const { d } = rig();
  assert.equal(planEntry(comment("hi", "t-x#c-q1"), d).route, "crew");
  assert.equal(planEntry(comment("hi", "t-x#a1"), d).route, undefined);
  assert.equal(planEntry(comment("hi", "t-x"), d).route, undefined);
  assert.equal(planEntry(comment("@fm hi", "t-x#c-q1"), d).route, undefined);
});
