// The two rule sets everything else rests on, as data: what a crew may do without asking (the permission rules), and which
// lane a task is in (the stage rules). One row per rule; a new rule is a new row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, parseRules } from "../server/rules.ts";
import { computeStage, type StageAgent, type StageTask } from "../server/stage.ts";

test("permission rules: reads and in-worktree writes pass; escapes, other writes, risky shell, fetches and odd requests escalate", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "e2e-perm-")));
  const home = join(base, "home"), wt = join(home, "worktrees", "abc", "crew"), root = join(base, "fm");
  mkdirSync(wt, { recursive: true });
  mkdirSync(join(root, "state", "tasks", "t1"), { recursive: true });
  symlinkSync(base, join(wt, "out")); // a link that leads out of the worktree
  const parsed = parseRules("```json fm-permission-rules\n" + JSON.stringify({
    mode: "enforce", allowKinds: ["tool"], read: true, writeWithin: ["$WORKTREE", "$ROOT/state/tasks/$TASK"],
    shell: { allow: ["^git (status|log|diff|show)( |$)", "^(ls|cat)( |$)"], denyChars: ";&|><`$()" }, fetchHosts: [],
  }) + "\n```\n");
  assert.equal(parsed.error, null);
  const ctx = { cwd: wt, root, task: "t1", paseoHome: home };
  const req = (detail: object | undefined, kind = "tool") => ({ id: "r", kind, name: "Tool", ...(detail ? { detail } : {}) }) as never;
  const rows: [string, object | undefined, string, string?][] = [
    ["a read anywhere", { type: "read", filePath: "/etc/hosts" }, "allow"],
    ["a search", { type: "search", query: "x" }, "allow"],
    ["a write inside the worktree", { type: "write", filePath: join(wt, "a.txt") }, "allow"],
    ["a write in the task's own folder", { type: "write", filePath: join(root, "state", "tasks", "t1", "n.md") }, "allow"],
    ["a write outside", { type: "write", filePath: join(base, "elsewhere.txt") }, "escalate"],
    ["a write that climbs out with ..", { type: "write", filePath: join(wt, "..", "..", "x.txt") }, "escalate"],
    ["a write through a link that leads out", { type: "write", filePath: join(wt, "out", "x.txt") }, "escalate"],
    ["a write in another task's folder", { type: "write", filePath: join(root, "state", "tasks", "t2", "n.md") }, "escalate"],
    ["an allowed shell command", { type: "shell", command: "git status" }, "allow"],
    ["a shell command that is not on the list", { type: "shell", command: "rm -rf x" }, "escalate"],
    ["a listed command chained to another", { type: "shell", command: "ls; rm x" }, "escalate"],
    ["a listed command with a redirect", { type: "shell", command: "cat a > b" }, "escalate"],
    ["a fetch", { type: "fetch", url: "https://example.com/x" }, "escalate"],
    ["a request with no detail", undefined, "escalate"],
    ["another kind of request", { type: "read", filePath: "/x" }, "escalate"],
  ];
  for (const [name, detail, want] of rows) {
    const kind = name.startsWith("another kind") ? "question" : "tool";
    assert.equal(classify(parsed.rules!, req(detail, kind), ctx).decision, want, name);
  }
});

test("stage rules: every task state, with and without a crew, a question or a reply, lands in the right lane", () => {
  const NOW = new Date("2026-10-24T12:00:00Z");
  const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
  const task = (over: Partial<StageTask> = {}): StageTask => ({ state: "active", since: ago(60), asks: [], ...over });
  const agent = (over: Partial<StageAgent> = {}): StageAgent => ({ id: "ag-1", status: "running", archived: false, createdAt: ago(50), lastActivityAt: ago(1), pendingPermissions: 0, ...over });
  const rows: [string, StageTask, StageAgent[], string, Parameters<typeof computeStage>[3]?][] = [
    ["queued with no crew waits its turn", task({ state: "queued" }), [], "next"],
    ["active with a running crew is running", task(), [agent()], "running"],
    ["active with a running crew and an open question needs the captain", task({ asks: [{} as never] }), [agent()], "you"],
    ["an open question with an idle crew needs the captain", task({ asks: [{} as never] }), [agent({ status: "idle" })], "you"],
    ["a question the captain answered waits on the first mate", task({ asks: [{ repliedAt: "x" } as never] }), [], "fm"],
    ["a permission request waits on the captain", task(), [agent({ pendingPermissions: 1 })], "you"],
    ["parked stays parked", task({ state: "parked" }), [agent({ status: "idle" })], "park"],
    ["blocked stays blocked", task({ state: "blocked", blocked_on: "x" } as never), [], "blocked"],
    ["done is done", task({ state: "done" }), [agent({ status: "idle" })], "done"],
    ["a done task still asking needs the captain", task({ state: "done", asks: [{} as never] }), [], "you"],
    ["an archived verdict is final", task({ state: "done" }), [agent()], "done", { archived: true }],
  ];
  for (const [name, t, agents, want, opts] of rows) {
    const group = computeStage(t, agents, NOW, opts ?? {}).group;
    assert.equal(group === ("parked" as string) ? "park" : group, want, name);
  }
});
