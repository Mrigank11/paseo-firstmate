// The plugin as Paseo runs it: the real entry (index.server.ts) is started with a stand-in of the plugin context, then driven
// through the hooks Paseo calls. Only Paseo itself is faked (its SDK handle, test/fake-paseo.ts). Waits are on observable
// effects (a message sent, a permission answered); the enforcer's clock is the one thing a test moves by hand.
process.env.TZ = "UTC";
process.env.LAVISH_AXI_BIN = "/nonexistent/lavish-axi.mjs";
process.env.LAVISH_AXI_PORT = "1";
process.env.PASEO_BIN = "/nonexistent/paseo";
process.env.FM_ENFORCER_SETTLE_MS = "5";
process.env.FM_ENFORCER_TICK_MS = "200";
process.env.FM_ENFORCER_GAP_MS = "150";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import contribute from "../index.server.ts";
import { FakeHosts, FakeWorld, assistant, fakePaseo, shell, type FakeAgent, type FakeHost } from "../test/fake-paseo.ts";
import { until } from "./harness.ts";

const RULES = (mode: string) => "# d\n\n- notify: plugin\n\n```json fm-permission-rules\n" + JSON.stringify({
  mode, allowKinds: ["tool"], read: true, writeWithin: ["$WORKTREE", "$ROOT/state/tasks/$TASK"],
  shell: { allow: ["^git (status|log|diff|show)( |$)", "^(ls|cat)( |$)"], denyChars: ";&|><`$()" }, fetchHosts: [],
}) + "\n```\n";
const CREW = { "fm.task": "t1", "fm.project": "demo", "fm.shape": "ship", "fm.notify": "plugin" };

/** Paseo's plugin context: records what the plugin registers, so a test can call the hooks the way Paseo would. */
function paseoContext(world: FakeWorld, hosts?: FakeHosts, values: Record<string, unknown> = {}) {
  const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
  const vetoes = new Map<string, unknown>();
  const rpcs: unknown[] = [];
  const ctx = { paseo: fakePaseo(world, hosts) };
  const server = {
    registerSettings: () => ({ read: async () => ({ status: "ready", values }), subscribe: () => () => {} }),
    handle: (rpc: unknown) => { rpcs.push(rpc); },
    on: (name: string, fn: (e: unknown, c: unknown) => unknown) => { handlers.set(name, fn); },
    addHook: (name: string, fn: unknown) => { vetoes.set(name, fn); },
  };
  return { server, handlers, vetoes, rpcs, fire: (name: string, event: unknown) => handlers.get(name)!(event, ctx) };
}

async function fixture(o: { decisions?: string; agents?: FakeAgent[]; noCrew?: boolean; tasks?: object[]; inbox?: object[]; hosts?: FakeHosts } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "e2e-hook-")));
  const root = join(base, "fm"), home = join(base, "home"), wt = join(home, "worktrees", "x", "crew");
  mkdirSync(join(root, "state", "projects", "demo"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(root, "state", "projects", "demo", "project.json"), JSON.stringify({ title: "Demo" }));
  writeFileSync(join(root, "state", "fleet.json"), JSON.stringify({ version: 2, tasks: o.tasks ?? [{ id: "t1", intent: "x", state: "active", project: "demo", shape: "ship" }] }));
  writeFileSync(join(root, "state", "firstmate.json"), JSON.stringify({ agentId: "fm-1" })); // what `bin/page claim` writes
  if (o.inbox) writeFileSync(join(root, "state", "projects", "demo", "inbox.jsonl"), o.inbox.map((e) => JSON.stringify(e) + "\n").join(""));
  if (o.decisions) writeFileSync(join(root, "state", "decisions.md"), o.decisions);
  const world = new FakeWorld().add({ id: "fm-1", status: "idle", labels: { firstmate: "true" } }, ...(o.noCrew ? [] : [{ id: "crew", status: "running" as const, labels: CREW, cwd: wt }]), ...(o.agents ?? []));
  const ctx = paseoContext(world, o.hosts, { firstmateRoot: root, readMarksPort: 0, canvasUrl: "off", lavishPort: 1 });
  const stop = contribute(ctx.server as never);
  // Paseo hands the plugin its SDK handle with the first event it delivers; until then the deck holds its first publish
  ctx.fire("agent.created", { agent: { id: "crew" } });
  // the plugin has read its settings once it has drawn the project's page
  await until(() => { try { readFileSync(join(root, "state", "projects", "demo", "page.html")); return true; } catch { return false; } }, "the plugin started");
  return { root, wt, world, ...ctx, stop: async () => { await (await stop)(); } };
}
const toFm = (w: FakeWorld) => w.sent.filter((s) => s.id === "fm-1");

test("the plugin loads: it registers its page RPC, every lifecycle hook and the launch check, and stops cleanly", async () => {
  const f = await fixture();
  assert.deepEqual([...f.handlers.keys()].sort(), ["agent.archived", "agent.closed", "agent.created", "agent.permission_requested", "agent.permission_resolved", "agent.turn_ended", "agent.turn_started", "workspace.archived", "workspace.created"]);
  assert.deepEqual([...f.vetoes.keys()].sort(), ["agent.create.before", "agent.open.before"]);
  assert.equal(f.rpcs.length, 1);
  await f.stop();
});

test("a crew ending its turn with DONE: wakes the first mate with the task, and narration wakes nobody", async () => {
  const f = await fixture();
  const end = (text: string, turnId: string) => f.fire("agent.turn_ended", { agent: { id: "crew", parentAgentId: "fm-1" }, turnId, outcome: { kind: "completed" }, timeline: [{ type: "user_message", text: "go" }, shell("ls"), assistant(text)] });
  await end("Starting the dev server", "turn-1");
  f.world.upsert({ id: "crew", status: "idle", labels: CREW });
  await end("DONE: abc @ def", "turn-2");
  await until(() => toFm(f.world).length > 0, "the first mate is woken");
  assert.equal(toFm(f.world).length, 1);
  assert.match(toFm(f.world)[0].text, /^## Crew DONE · t1\n/);
  await f.stop();
});

test("a safe permission request is allowed, an unsafe one is escalated to the first mate and never answered", async () => {
  const f = await fixture({ decisions: RULES("enforce") });
  const req = (id: string, detail: object) => f.fire("agent.permission_requested", { agent: { id: "crew", parentAgentId: "fm-1" }, request: { id, kind: "tool", name: "Tool", detail } });
  await req("r1", { type: "read", filePath: "/etc/hosts" });
  await req("r2", { type: "write", filePath: join(f.root, "..", "elsewhere.txt"), content: "x" });
  await until(() => f.world.responded.length > 0 && toFm(f.world).length > 0, "one allowed, one escalated");
  assert.deepEqual(f.world.responded.map((r) => r.requestId), ["r1"]);
  assert.match(toFm(f.world)[0].text, /^## Crew PERMISSION · t1\nwrite: /);
  await f.stop();
});

test("an idle first mate that owns a task is reminded, reminded once more, then the task shows as stalled", async () => {
  // a captain's pick waiting for the first mate, with no crew running: the one thing the first mate owns
  const pick = { id: "t1", intent: "x", state: "active", project: "demo", shape: "ship", asks: [{ id: "a1", text: "Which?", since: "2026-10-21T09:00:00Z", options: ["A", "B"] }] };
  // the captain has answered it on the page and the first mate has it, with no reply yet
  const comment = { id: "c-1", at: "2026-10-21T09:05:00Z", project: "demo", prompt: { prompt: "B", selector: "#t-t1" }, delivered: true, answered: false, target: "t-t1#a1", text: "B" };
  const f = await fixture({ noCrew: true, tasks: [pick], inbox: [comment] });
  const row = () => { try { return JSON.parse(readFileSync(join(f.root, "state", "stages.json"), "utf8")).rows.find((r: any) => r.id === "t1"); } catch { return undefined; } };
  await until(() => row()?.owner === "firstmate", () => "the task is the first mate's: " + JSON.stringify(row()));
  const endTurn = (turnId: string) => f.fire("agent.turn_ended", { agent: { id: "fm-1" }, turnId, outcome: { kind: "completed" }, timeline: [assistant("ok")] });
  const reminders = () => toFm(f.world).filter((m) => /^## With you · demo/.test(m.text));
  const stalledNow = () => row()?.stage ?? "";
  await endTurn("t0");
  await until(() => reminders().length === 1, () => "first reminder: " + JSON.stringify([f.world.sent, row()]));
  assert.match(reminders()[0].text, /t1/);
  await endTurn("t1"); // it did nothing about it
  await until(() => reminders().length === 2, "second reminder after the gap");
  await endTurn("t2"); // and nothing again
  await until(() => /first mate stalled/i.test(stalledNow()), "the task shows as stalled");
  assert.equal(reminders().length, 2, "never a third");
  await f.stop();
});

test("a crew on another host finishing wakes the first mate on this one", async () => {
  const crew = (status: "running" | "idle", items: ReturnType<typeof assistant>[]) => ({ id: "mac-crew", status, createdAt: "2026-10-21T10:00:00Z", updatedAt: "2026-10-21T10:05:00Z", labels: { ...CREW, "paseo.parent-agent-id": "fm-1" }, items });
  const mac: FakeHost = { serverId: "srv_mac", label: "mac", world: new FakeWorld().add(crew("running", [assistant("working")])) };
  const f = await fixture({ noCrew: true, hosts: new FakeHosts(mac) });
  // the plugin has seen the crew working (it never replays what it did not watch begin)
  await until(() => { try { return /mac-crew/.test(readFileSync(join(f.root, "state", "remote-turns.json"), "utf8")); } catch { return false; } }, "the host's crew is followed");
  mac.world.upsert(crew("idle", [assistant("DONE: abc @ def")]));
  await until(() => toFm(f.world).some((m) => /^## Crew DONE · t1/.test(m.text)), () => "the first mate is woken: " + JSON.stringify(f.world.sent));
  assert.equal(toFm(f.world).filter((m) => /^## Crew DONE/.test(m.text)).length, 1);
  await f.stop();
});
