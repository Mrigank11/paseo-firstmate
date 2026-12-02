// Crews on another Paseo host (a Mac linked to this daemon): the page and stage show them, an offline host reads as unknown
// and is never asked, and a host that never answers cannot hold up the page. Real: the deck. Faked: the other Paseo host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeHosts, FakeWorld, assistant, type FakeHost } from "../test/fake-paseo.ts";
import { rig, until } from "./harness.ts";

const LABELS = { "fm.task": "ux", "fm.project": "demo" };
const crew = (id: string, createdAt: string, status: "running" | "idle") => ({ id, status, createdAt, updatedAt: createdAt, labels: LABELS, items: [assistant(`working in ${id}`)] });

async function macRig() {
  const mac: FakeHost = { serverId: "srv_mac", label: "mac", lastOnlineAt: "2026-10-22T14:03:00Z", world: new FakeWorld().add(crew("mac-older", "2026-10-21T09:00:00Z", "idle"), crew("mac-new", "2026-10-22T09:00:00Z", "running")) };
  const r = await rig([{ id: "ux", intent: "ux", state: "active", project: "demo", shape: "ship" }], { hosts: new FakeHosts(mac), ttlMs: 0, agents: [crew("old-local", "2026-10-20T09:00:00Z", "idle")] });
  const row = () => r.deck.snapshot()?.rows.find((x) => x.id === "ux");
  await until(() => row()?.agentId === "mac-new", () => "the Mac crew is the task's crew: " + JSON.stringify(row()));
  return { ...r, mac, row, stop: () => { r.stop(); r.ports.sdkPort()?.hosts?.stop(); } };
}

test("a task with crews here and on the Mac follows the newest, which is on the Mac, and says so", async () => {
  const r = await macRig();
  assert.deepEqual([r.row()?.agentId, r.row()?.host, r.row()?.stage], ["mac-new", "mac", "Running"]);
  r.stop();
});

test("while the Mac is offline its crew reads as unknown, never as gone, and the host is not asked", async () => {
  const r = await macRig();
  r.mac.status = "offline";
  r.mac.world.calls.length = 0;
  r.deck.onAgentEvent("mac-new", "srv_mac");
  await until(async () => { await r.deck.render("demo"); await r.deck.publishStages(); return r.row()?.stage === "Unknown · mac offline"; }, () => "unknown while offline: " + JSON.stringify(r.row()));
  assert.equal(r.row()?.agentId, "mac-new", "an old local crew does not take its place");
  assert.deepEqual(r.mac.world.calls, []);
  r.stop();
});

test("a host that never answers cannot hold up the page", async () => {
  const r = await macRig();
  r.mac.world.hang = true;
  const t0 = Date.now();
  await r.deck.render("demo");
  await r.deck.publishStages();
  assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
  assert.equal(r.row()?.agentId, "mac-new");
  r.stop();
});
