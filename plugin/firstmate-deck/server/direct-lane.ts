// The direct lane: plan where a new inbox entry goes (the first mate, as before, or the crew) and hand it to the crew.
// `planEntry` is pure and synchronous (the entry is written to the inbox as planned); `deliverToCrew` is the one send. A crew
// that cannot take it, or a send that fails, comes back as a reason and the caller gives the entry to the first mate with that
// reason on its line, so a direct pick or comment is never lost.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { crewMessage, decideRoute, parseRoutePrefix, type CrewState, type Kind } from "./direct.ts";
import { parseTarget } from "./relay.ts";
import type { InboxEntry } from "./store.ts";

export type LaneDeps = {
  /** The task's current crew agent and whether it can take a message now; undefined when there is none. */
  crewOf(task: string): { id: string; state: CrewState } | undefined;
  /** Steer the crew agent. */
  send(agentId: string, text: string): Promise<void>;
  /** Answer one of the crew's canvas questions through agent-canvas (the question is then answered there). */
  deliverPick(agentId: string, askId: string, value: string): Promise<void>;
  titleOf?(task: string): string | undefined;
};

const GONE: CrewState = { ok: false, why: "crew gone" };

/** The entry as it is stored: its route, the note when the crew could not have it, the prefix taken off the text. */
export function planEntry(e: InboxEntry, d: LaneDeps): InboxEntry {
  if (e.stale) return e;
  let task: string | undefined,
    kind: Kind,
    text = e.text,
    prefix: "crew" | "fm" | undefined;
  if (e.choice) {
    task = e.choice.task;
    kind = e.choice.ask.startsWith("c-") ? "canvas-pick" : "ask-pick";
  } else {
    const at = parseTarget(e.target);
    task = at?.task;
    kind = at ? "comment" : "page-comment";
    const pre = parseRoutePrefix(e.text);
    prefix = pre.to;
    text = pre.text;
  }
  const have = task ? d.crewOf(task) : undefined;
  const crew: CrewState = have ? have.state : GONE;
  const wants = kind === "page-comment" ? { to: prefix ?? "fm" } : decideRoute({ kind, crew: { ok: true }, shift: e.shift, prefix });
  const got = decideRoute({ kind, crew, shift: e.shift, prefix });
  const out: InboxEntry = { ...e, text };
  if (got.to === "crew") out.route = "crew";
  else if ((wants.to === "crew" || (kind === "page-comment" && prefix === "crew")) && got.why) out.routeNote = got.why;
  return out;
}

/** Hand a planned crew entry to the crew. */
export async function deliverToCrew(e: InboxEntry, d: LaneDeps): Promise<{ ok: true } | { ok: false; why: string }> {
  const task = e.choice?.task ?? parseTarget(e.target)?.task;
  const have = task ? d.crewOf(task) : undefined;
  const state = have ? have.state : GONE;
  if (!have || !state.ok) return { ok: false, why: state.ok ? "crew gone" : state.why };
  try {
    if (e.choice?.ask.startsWith("c-")) await d.deliverPick(have.id, e.choice.ask.slice(2), e.choice.option);
    else await d.send(have.id, crewMessage(task!, e, task ? d.titleOf?.(task) : undefined));
  } catch (err) {
    return { ok: false, why: `the crew did not take it (${(err as Error).message})` };
  }
  return { ok: true };
}

/** The relay key agent-canvas shares with the first mate's tools (AGENT_CANVAS_KEY_FILE overrides). */
export const relayKeyFile = (env: NodeJS.ProcessEnv = process.env): string =>
  env.AGENT_CANVAS_KEY_FILE || join(env.PASEO_HOME || join(homedir(), ".paseo"), "agent-canvas", "relay.key");

/** Answer a canvas question the way `bin/page canvas-answer` does: agent-canvas /api/fm/deliver, with the relay key. Throws on any refusal. */
export async function deliverCanvasPick(
  base: string,
  keyFile: string,
  agentId: string,
  askId: string,
  value: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const key = readFileSync(keyFile, "utf8").trim();
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 10_000);
  try {
    const r = await fetchFn(`${base.replace(/\/+$/, "")}/api/fm/deliver`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-canvas-key": key },
      body: JSON.stringify({ agentId, askId, value }),
      signal: ac.signal,
    });
    const text = await r.text();
    let body: any = {};
    try {
      body = JSON.parse(text);
    } catch {}
    if (!r.ok || body?.ok === false) throw new Error(`agent-canvas refused (${r.status}): ${body?.error ?? text.slice(0, 120)}`);
  } finally {
    clearTimeout(t);
  }
}
