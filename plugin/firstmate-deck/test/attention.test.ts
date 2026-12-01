// The browser tab and the "new" dots: attention keys (what is news and what is not), the stored "seen" state, the
// page script's use of Lavish's setDocumentMeta, and the Lavish binary setting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanUi, mergeUi } from "../server/marks.ts";
import { MarksServer, readUi } from "../server/marks-server.ts";
import { renderProject, stagesOf, type AgentView } from "../server/render.ts";
import { attentionOf } from "../server/attention.ts";
import { loadProject } from "../server/state.ts";
import { resolveConfig } from "../server/config.ts";
import { resolveLavishBin } from "../server/lavish.ts";

function world(tasks: object[], comments: object[] = []) {
  const root = mkdtempSync(join(tmpdir(), "attn-"));
  const p = join(root, "state", "projects", "demo");
  mkdirSync(join(p, "sections"), { recursive: true });
  writeFileSync(join(p, "project.json"), JSON.stringify({ title: "Demo", sections: [] }));
  writeFileSync(join(root, "state", "fleet.json"), JSON.stringify({ version: 2, tasks }));
  if (comments.length) writeFileSync(join(p, "inbox.jsonl"), comments.map((c) => JSON.stringify(c)).join("\n") + "\n");
  return { root, p };
}
const NOW = new Date("2026-10-25T10:00:00Z");
const view = (recent: string[], status: AgentView["status"] = "running"): AgentView => ({ status, stepCount: recent.length, recent });
const T = (state: string, extra: object = {}) => ({ id: "a", intent: "a", state, project: "demo", ...extra });
function keysFor(tasks: object[], v: AgentView = view(["one"]), comments: object[] = []) {
  const { root } = world(tasks, comments);
  const model = loadProject(root, "demo");
  const labeled = { a: [{ id: "ag", status: v.status, archived: false, createdAt: "2026-10-25T09:00:00Z" }] };
  const o = { now: NOW, paseoAgentUrl: (id: string) => id, tickSeconds: 1, labeled };
  const stages = stagesOf(model, { ag: v }, o);
  return attentionOf(model, [...model.tasks, ...model.archive], stages);
}

test("attention keys: a stage change is news, step churn and agent flicker are not", () => {
  const running = keysFor([T("active")]);
  assert.equal(keysFor([T("active")], view(["one", "two", "three"])).keys["t-a"], running.keys["t-a"], "step churn");
  assert.equal(
    keysFor([T("active")], { ...view(["one"]), updatedAt: "2026-10-25T09:59:00Z", stale: true }).keys["t-a"],
    running.keys["t-a"],
    "timestamps and staleness of the view",
  );
  assert.notEqual(keysFor([T("done")], view(["one"], "idle")).keys["t-a"], running.keys["t-a"], "running -> done");
  assert.notEqual(keysFor([T("active"), { id: "b", intent: "b", state: "active", project: "demo" }]).keys["t-b"], undefined, "a new task has a key");
});

test("attention keys: a new ask, a reply and an edited card are news; needsYou counts the Needs-you group", () => {
  const base = keysFor([T("active")]);
  const asked = keysFor([T("active", { asks: [{ id: "a1", text: "which?", options: ["x", "y"], since: "2026-10-25T09:30:00Z" }] })]);
  assert.notEqual(asked.keys["t-a"], base.keys["t-a"], "an open ask");
  assert.equal(asked.needsYou, 1);
  assert.equal(base.needsYou, 0);
  const c = { id: "c1", at: "2026-10-25T09:40:00Z", target: "t-a", text: "hi", delivered: true, answered: false };
  assert.equal(keysFor([T("active")], view(["one"]), [c]).keys["t-a"], base.keys["t-a"], "a captain comment alone is not news");
  assert.notEqual(keysFor([T("active")], view(["one"]), [{ ...c, answered: true }]).keys["t-a"], base.keys["t-a"], "the first mate answered it");
  const w = world([T("active")]);
  mkdirSync(join(w.root, "state", "tasks", "a"), { recursive: true });
  writeFileSync(join(w.root, "state", "tasks", "a", "card.md"), "new card text");
  const m = loadProject(w.root, "demo");
  const edited = attentionOf(m, m.tasks, stagesOf(m, {}, { now: NOW }));
  const m0 = loadProject(world([T("active")]).root, "demo");
  assert.notEqual(edited.keys["t-a"], attentionOf(m0, m0.tasks, stagesOf(m0, {}, { now: NOW })).keys["t-a"], "an edited card");
});

test("the data carries the count and a key per task, the stored seen keys travel with the marks, and the page file is still", () => {
  const w = world([T("active")]);
  const m = loadProject(w.root, "demo");
  const o = { now: NOW, paseoAgentUrl: (id: string) => id, tickSeconds: 1 };
  const a = renderProject(m, {}, o);
  assert.deepEqual([a.view.globals.attention.n, a.view.globals.attention.title], [0, "Demo"]);
  assert.equal(a.view.cards.a.attn, a.attention.keys["t-a"]);
  assert.equal(a.view.globals.attention.page, a.attention.keys.page);
  const b = renderProject({ ...m, seen: { at: "2026-10-25T09:00:00.000Z", keys: { "t-a": "00000000" } } }, {}, o);
  assert.equal(a.signature, b.signature, "page.html stays still");
});

test("seen state: cleaned, newest wins whole, an old tab cannot un-see", () => {
  assert.equal(cleanUi({ s: { at: "yesterday", keys: {} } }).s, undefined, "bad timestamp");
  assert.deepEqual(cleanUi({ s: { at: "2026-10-25T10:00:00.000Z", keys: { "t-a": "ab12", "t-b": "NOPE", "bad key!": "ab" } } }).s, {
    at: "2026-10-25T10:00:00.000Z",
    keys: { "t-a": "ab12" },
  });
  const newer = { o: {}, r: {}, s: { at: "2026-10-25T10:00:10.000Z", keys: { "t-a": "bb" } } };
  const older = { o: {}, r: {}, s: { at: "2026-10-25T10:00:00.000Z", keys: { "t-a": "aa" } } };
  assert.deepEqual(mergeUi(newer, older).s, newer.s);
  assert.deepEqual(mergeUi(older, newer).s, newer.s);
  assert.equal(mergeUi({ o: {}, r: {} }, { o: { x: 1 }, r: {} }).s, undefined, "a post without s leaves it absent");
  assert.deepEqual(mergeUi(newer, { o: { x: 1 }, r: {} }).s, newer.s, "and keeps what is stored");
});

test("the marks endpoint stores and returns the seen keys", async () => {
  const w = world([T("active")]);
  const srv = new MarksServer(() => w.root);
  const port = 40000 + Math.floor(Math.random() * 2000);
  await srv.listen(["127.0.0.1"], port);
  const url = `http://127.0.0.1:${port}/demo/state`;
  const body = { s: { at: "2026-10-25T10:00:00.000Z", keys: { "t-a": "abc" } } };
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body) });
  assert.equal(res.status, 200);
  assert.deepEqual((await (await fetch(url)).json()).s, body.s);
  assert.deepEqual(readUi(w.root, "demo").s, body.s);
  await srv.close();
});

// ---- the Lavish binary setting
test("lavishBin: a setting only; default untouched; a missing path is an error, not a silent fallback", async () => {
  assert.equal(resolveConfig({}, { LAVISH_AXI_BIN: "/x" }).lavishBin, undefined);
  assert.equal(resolveConfig({ lavishBin: "  /opt/lavish/cli.mjs " }, {}).lavishBin, "/opt/lavish/cli.mjs");
  assert.equal(resolveConfig({ lavishBin: "" }, {}).lavishBin, undefined);
  const dir = mkdtempSync(join(tmpdir(), "lbin-"));
  const bin = join(dir, "cli.mjs");
  writeFileSync(bin, "");
  assert.equal(await resolveLavishBin(bin), bin);
  await assert.rejects(resolveLavishBin(join(dir, "nope.mjs")), /does not exist/);
});

test("the page script block holds no literal closing body/head/html tag: Lavish injects its SDK at the first one", () => {
  const w = world([T("active")]);
  const r = renderProject(loadProject(w.root, "demo"), {}, { now: NOW, paseoAgentUrl: (id: string) => id, tickSeconds: 1 });
  const script = r.page.slice(r.page.lastIndexOf("<script>"));
  const head = script.slice(0, script.lastIndexOf("</script>"));
  assert.ok(!/<\/(body|head|html)/i.test(head), "escaped as <\\/body> inside the script");
  assert.equal((r.page.match(/<\/body>/g) ?? []).length, 1, "the real one is the only one");
});
