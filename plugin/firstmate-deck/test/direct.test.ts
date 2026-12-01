import { test } from "node:test";
import assert from "node:assert/strict";
import { crewMessage, crewStateOf, decideRoute, defaultSide, fyiLines, parseRoutePrefix, routeFor } from "../server/direct.ts";

const OK = { ok: true } as const;
const GONE = { ok: false, why: "crew gone" } as const;

test("crewStateOf: live crews take it; gone, permission pending and offline hosts do not", () => {
  assert.deepEqual(crewStateOf({ status: "running", archived: false }), OK);
  assert.deepEqual(crewStateOf({ status: "idle", archived: false, pendingPermissions: 0 }), OK);
  assert.deepEqual(crewStateOf(undefined), { ok: false, why: "crew gone" });
  assert.deepEqual(crewStateOf({ status: "idle", archived: true }), { ok: false, why: "crew gone" });
  assert.deepEqual(crewStateOf({ status: "closed", archived: false }), { ok: false, why: "crew gone" });
  assert.deepEqual(crewStateOf({ status: "error", archived: false }), { ok: false, why: "crew gone" });
  assert.deepEqual(crewStateOf({ status: "running", archived: false, pendingPermissions: 1 }), { ok: false, why: "permission pending" });
  assert.deepEqual(crewStateOf({ status: "unknown", archived: false, hostOffline: { label: "mac", since: 1 } as any }), { ok: false, why: "host offline" });
});

test("routeFor: whoever asked is the default, the other side is the Shift flip", () => {
  assert.deepEqual(routeFor("canvas-pick", OK), { to: "crew", alt: "fm" });
  assert.deepEqual(routeFor("ask-pick", OK), { to: "fm", alt: "crew" });
  assert.deepEqual(routeFor("comment", OK), { to: "fm", alt: "crew" });
  // crew cannot take it: first mate, with the reason, and nothing to flip to
  assert.deepEqual(routeFor("canvas-pick", GONE), { to: "fm", why: "crew gone" });
  assert.deepEqual(routeFor("ask-pick", GONE), { to: "fm", why: "crew gone" });
});

test("decideRoute: picks", () => {
  assert.deepEqual(decideRoute({ kind: "canvas-pick", crew: OK }), { to: "crew" });
  assert.deepEqual(decideRoute({ kind: "canvas-pick", crew: OK, shift: true }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "ask-pick", crew: OK }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "ask-pick", crew: OK, shift: true }), { to: "crew" });
  // Shift does nothing when the crew is not there
  assert.deepEqual(decideRoute({ kind: "ask-pick", crew: GONE, shift: true }), { to: "fm", why: "crew gone" });
  assert.deepEqual(decideRoute({ kind: "canvas-pick", crew: GONE }), { to: "fm", why: "crew gone" });
});

test("decideRoute: comments route by their first word", () => {
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, prefix: "crew" }), { to: "crew" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, prefix: "fm" }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: GONE, prefix: "crew" }), { to: "fm", why: "crew gone" });
  // a page-level comment has no crew
  assert.deepEqual(decideRoute({ kind: "page-comment", crew: OK, prefix: "crew" }), { to: "fm", why: "a page comment has no crew" });
});

test("parseRoutePrefix: @crew / @fm, or crew: / fm: if Lavish strips the @", () => {
  assert.deepEqual(parseRoutePrefix("@crew also cover the iPad flow"), { to: "crew", text: "also cover the iPad flow" });
  assert.deepEqual(parseRoutePrefix("  @CREW, also cover"), { to: "crew", text: "also cover" });
  assert.deepEqual(parseRoutePrefix("@fm merge it"), { to: "fm", text: "merge it" });
  assert.deepEqual(parseRoutePrefix("crew: use the staging db"), { to: "crew", text: "use the staging db" });
  assert.deepEqual(parseRoutePrefix("fm: plan a cleanup"), { to: "fm", text: "plan a cleanup" });
  assert.deepEqual(parseRoutePrefix("@crew"), { to: "crew", text: "" });
  // the pop-up's stamp ("→ crew:" / "→ first mate:") is taken the same way, and wins over a typed @ after it
  assert.deepEqual(parseRoutePrefix("→ crew: rerun the e2e"), { to: "crew", text: "rerun the e2e" });
  assert.deepEqual(parseRoutePrefix("→ first mate: merge it"), { to: "fm", text: "merge it" });
  assert.deepEqual(parseRoutePrefix("→ first mate: @crew hi"), { to: "fm", text: "@crew hi" });
  assert.deepEqual(parseRoutePrefix("→ crew:"), { to: "crew", text: "" });
  // not a prefix
  assert.equal(parseRoutePrefix("the crew should stop").to, undefined);
  assert.equal(parseRoutePrefix("@crewmate hi").to, undefined);
  assert.equal(parseRoutePrefix("crewing up").to, undefined);
  assert.equal(parseRoutePrefix("look at @crew later").to, undefined);
  assert.equal(parseRoutePrefix("plain").text, "plain");
});

test("crewMessage: a comment and a pick, with the bounce line", () => {
  const c = crewMessage("deck-x", { text: "also cover the iPad flow" }, "Deck x");
  assert.match(c, /^## Captain comment on your card · deck-x/);
  assert.match(c, /also cover the iPad flow/);
  assert.match(c, /BLOCKED: out-of-scope/);
  const p = crewMessage("deck-x", { text: "Picked: A", choice: { task: "deck-x", ask: "a2", option: "A", askText: "Which plan?" } }, "Deck x");
  assert.match(p, /Captain pick on your card/);
  assert.match(p, /"A"/);
  assert.match(p, /Which plan\?/);
});

test("fyiLines: one line per crew delivery, with the target and what was said", () => {
  const lines = fyiLines([
    { id: "c-1", target: "t-deck-x", text: "also cover the iPad flow", route: "crew" },
    { id: "c-2", target: "t-deck-x#c-q1", text: "Picked: A", choice: { ask: "c-q1", option: "A" }, route: "crew" },
  ]);
  assert.equal(lines[0], "Already delivered straight to the crew, for your information (nothing to do unless a rule was missed):");
  assert.match(lines[1], /^- \[t-deck-x\] \(c-1\) "also cover the iPad flow"$/);
  assert.match(lines[2], /^- \[t-deck-x#c-q1\] \(c-2\) picked option "A"$/);
  assert.deepEqual(fyiLines([]), []);
});

test("defaultSide: the one rule (where x crew x Shift)", () => {
  const T = (w: any, c: any, s?: boolean) => defaultSide(w, c, s);
  assert.deepEqual(T("canvas-question", OK), { to: "crew", alt: "fm" });
  assert.deepEqual(T("canvas-question", OK, true), { to: "fm", alt: "crew" });
  assert.deepEqual(T("registry-ask", OK), { to: "fm", alt: "crew" });
  assert.deepEqual(T("registry-ask", OK, true), { to: "crew", alt: "fm" });
  assert.deepEqual(T("card", OK), { to: "fm", alt: "crew" });
  assert.deepEqual(T("card", OK, true), { to: "crew", alt: "fm" });
  // crew gone: first mate with the reason, Shift cannot flip it
  for (const w of ["canvas-question", "registry-ask", "card"]) for (const s of [false, true]) assert.deepEqual(T(w, GONE, s), { to: "fm", why: "crew gone" });
});

test("an unstamped comment goes where the pop-up would have opened", () => {
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, target: "t-x#c-q1" }), { to: "crew" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, target: "t-x#a1" }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, target: "t-x" }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: OK, target: "t-x#c-q1", prefix: "fm" }), { to: "fm" });
  assert.deepEqual(decideRoute({ kind: "comment", crew: GONE, target: "t-x#c-q1" }), { to: "fm", why: "crew gone" });
});
