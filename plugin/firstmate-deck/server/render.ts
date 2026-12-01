// renderProject: ProjectModel + live agent views -> { page, signature, view }. Pure, no I/O. `page` is a skeleton; the task list
// travels as data (view.ts) and the browser draws it (card-script.ts).
import { createHash } from "node:crypto";
import { cut } from "./humanize.ts";
import type { Recap } from "./recap.ts";
import { cardHash } from "./marks.ts";
import { cardScript, draw } from "./card-script.ts";
import {
  steadyCard,
  steadyFlag,
  type AgentLine,
  type AskView,
  type Body,
  type CanvasStrip,
  type Card,
  type Chip,
  type Flag,
  type Link,
  type Option,
  type ProjectView,
  type RawAsk,
  type Rt,
  type Recap as RecapStrip,
  type Trail,
} from "./view.ts";
import { inline, linkBluf, linkLine, markdown } from "./markdown.ts";
import { ICON, svg } from "./icons.ts";
import { navScript } from "./nav-script.ts";
import { pageScript } from "./page-script.ts";
import { IDIOMORPH_SOURCE } from "./morph-source.ts";
import { CSS, scaleText } from "./style.ts";
import type { ProjectModel, Task, TrailComment } from "./state.ts";
import { activeSinceOf, applyStalled, computeStage, currentAgent, stageAgentsFor, type GroupKey, type LabeledAgent, type Stage } from "./stage.ts";
import { attentionOf, type Attention } from "./attention.ts";
import { notifyPageSide } from "./notify.ts";
import { canvasInput, clickedPick, SAFE_ASK } from "./canvas-view.ts";
import { crewStateOf, routeFor } from "./direct.ts";
import type { CanvasData, FmSummary } from "./canvas-port.ts";

export type AgentView = {
  status: "initializing" | "idle" | "running" | "error" | "closed" | "archived" | "unknown";
  createdAt?: string;
  updatedAt?: string;
  model?: string;
  thinking?: string;
  stepCount: number;
  /** `stepCount` is a lower bound: only a bounded tail of the agent's timeline was read. */
  stepsAtLeast?: boolean;
  /** Last-known state, shown while the daemon cannot be asked (no SDK handle yet, or the last refresh failed). */
  stale?: boolean;
  /** Already humanized, oldest first, max 8. */
  recent: string[];
  /** The DONE:/BLOCKED: line, if any. */
  final?: string;
};

export const STALE_PILL = "status unknown (reconnecting)";

export type Banner = { kind: "unreachable" | "ended" | "plugin-down" | "state"; text: string };

export type RenderOpts = {
  now: Date;
  paseoAgentUrl: (id: string) => string;
  /** The paseo:// link that opens an agent in the Paseo app. Null (or no function) while the daemon's server ID is unknown: no "app ↗" link then. */
  paseoAppUrl?: (id: string) => string | null;
  banner?: Banner;
  tickSeconds: number;
  /** How often the plugin re-renders even when nothing changed (it says so in the page text). Default 20. */
  refreshSeconds?: number;
  /** The deck's own web server as the captain reaches it, and this page's key: the page connects there for its data. Without it the page says the server is off. */
  feed?: { base: string; key: string };
  /** The opt-in page for notifications (notify.ts). With it the page has a "Notify me" button. */
  notifyUrl?: string;
  /** Paseo agents found by their `fm.task` label, per task id (runtime.ts). Without them a v1 task's `agentId` stands in. */
  labeled?: Record<string, LabeledAgent[]>;
  /** What agent-canvas says about those agents (canvas-port.ts). Absent = no canvas: cards and stages are the registry's and Paseo's alone. */
  canvas?: CanvasData;
  /** Tasks the enforcer gave up on: the first mate ignored them (enforcer.ts). Applied only while the task is still in the situation (`fp`) it was judged in. */
  stalled?: Record<string, { fp: string; why: string }>;
};

export type Rendered = { page: string; signature: string; attention: Attention; view: ProjectView };

const GROUPS = [
  ["you", "Needs you"],
  ["fm", "With the first mate"],
  ["running", "Running"],
  ["blocked", "Blocked"],
  ["next", "Next up"],
  ["parked", "Parked"],
  ["done", "Done"],
] as const;

const DEFAULT_TITLES: Record<string, string> = {
  endpoints: "Endpoints & creds",
  flags: "Flags",
  code: "Local code changes",
  decisions: "Decisions",
  how: "How it runs",
};

const ACTIVE = new Set(["running", "initializing"]);

export const esc = (s: unknown): string =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

const pad = (n: number) => String(n).padStart(2, "0");

export function dur(sec: number): string {
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${pad(m % 60)} min` : `${Math.floor(m / 1440)} d`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A fixed past moment as the page writes it: the time, with the date when it was not today. */
function sinceLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/** "mac offline since 14:03": why a crew on that host is unknown. */
export const offlineText = (o: { label: string; since: string }, now: Date): string => `${o.label} offline since ${sinceLabel(o.since, now)}`;

const titleCase = (s: string) => s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** The task's computed stage (stage.ts): from the registry's intent, its asks, and the Paseo agents carrying its label. */
export function stageOf(
  t: Task,
  live: boolean,
  o: { now: Date; labeled?: RenderOpts["labeled"]; canvas?: CanvasData; comments?: TrailComment[]; stalled?: RenderOpts["stalled"] },
  view: (id: string) => AgentView | undefined = () => undefined,
): Stage {
  if (!live)
    return computeStage(t, t.agents?.length ? [{ id: t.agents[t.agents.length - 1], status: "idle", archived: false, pendingPermissions: 0 }] : [], o.now, {
      archived: true,
    });
  const agents = stageAgentsFor(o.labeled?.[t.id], view);
  const cur = currentAgent(agents);
  const canvas = cur && o.canvas?.status === "ok" ? canvasInput(o.canvas.summaries[cur.id], t.id, o.comments ?? [], activeSinceOf(cur)) : undefined;
  const st = computeStage(t, agents, o.now, { canvas });
  const sl = o.stalled?.[t.id];
  return sl && sl.fp === st.fp ? applyStalled(st, sl.why) : st;
}

export function groupOf(t: Task, live: boolean, now = new Date(), labeled?: RenderOpts["labeled"], view?: (id: string) => AgentView | undefined): GroupKey {
  return stageOf(t, live, { now, labeled }, view).group;
}

function pill(group: GroupKey, ast: string): [string, string] {
  if (ACTIVE.has(ast)) return ["running", "running"];
  if (ast === "error") return ["error", "error"];
  if (group === "you") return ["you", "waiting on you"];
  if (group === "done") return ["done", "done"];
  return ["idle", ast || "idle"];
}

/** The card's agent line, as data. `withCanvas`: the canvas below it replaces the recent-steps list and carries the Paseo link. */
function agentLine(t: Task, group: GroupKey, view: AgentView | undefined, o: RenderOpts, st: Stage, withCanvas = false): { line?: AgentLine; steps?: string } {
  const aid = st.agentId;
  const flags: Flag[] = st.flags.map((f) => ({ key: f.key, text: f.text, ...(f.drift ? { drift: true } : {}), ...(f.since ? { since: f.since } : {}) }));
  if (!aid) {
    // no agent to show: Dispatching and Lost still say where the task stands, and so does any drift flag
    if (!st.flags.length && group !== "running" && group !== "fm") return {};
    return { line: { pill: ["idle", st.stage], flags } };
  }
  const url = o.paseoAgentUrl(aid);
  const app = o.paseoAppUrl?.(aid);
  const links = { url, ...(app ? { app } : {}) };
  const crew = o.labeled?.[t.id]?.find((x) => x.id === aid);
  if (group === "done") {
    // frozen: the agent id may be reused later, so show none of its live state
    const pillDone: [string, string] = st.failed ? ["error", "failed"] : ["done", "done"];
    return { line: { pill: pillDone, done: true, flags, ...links, ...(t.provider ? { who: t.provider } : {}) } };
  }
  const a: AgentView = view ?? { status: "unknown", stepCount: 0, recent: [] };
  const away = crew?.hostOffline; // its host is offline: what the view says is only what was last seen
  const ast = away || a.stale ? "unknown" : a.status;
  const [cls, label] = away ? ["idle", `unknown · ${offlineText(away, o.now)}`] : a.stale ? ["idle", STALE_PILL] : pill(group, ast);
  const c = a.createdAt ? new Date(a.createdAt) : null;
  const u = a.updatedAt ? new Date(a.updatedAt) : null;
  const ok = (d: Date | null): d is Date => !!d && !isNaN(d.getTime());
  // a running agent's elapsed time moves with the clock, so the data carries only when it started and the browser writes
  // "N min so far" (page-script.ts clocks); a finished one's duration is fixed text
  const timed = !away && !a.stale && ok(c) && ok(u);
  const running = timed && ACTIVE.has(ast);
  // Paseo has no record of the agent (or none yet): fall back to the provider/model the task itself names
  const model = [a.model || t.provider, a.thinking].filter(Boolean).join(" ");
  const before = a.stepCount ? [`${a.stepCount}${a.stepsAtLeast ? "+" : ""} steps`] : [];
  const after = [timed && !running ? `took ${dur((u!.getTime() - c!.getTime()) / 1000)}` : "", model, ast === "archived" ? "archived" : ""].filter(Boolean);
  // the pill already says which host is away and since when
  const stage = away && st.stage.startsWith("Unknown") ? "" : st.stage;
  const line: AgentLine = {
    pill: [cls, label],
    stage,
    flags: away ? flags.filter((f) => f.key !== "host-offline") : flags,
    before,
    after,
    ...(running ? { since: c!.getTime() } : {}),
    ...(withCanvas ? {} : links),
  };
  const cur = ACTIVE.has(ast) && a.recent.length ? a.recent[a.recent.length - 1] : a.final || a.recent[a.recent.length - 1] || "";
  if (withCanvas || !cur) return { line };
  line.cur = cut(cur, 160);
  if (!a.recent.length) return { line };
  line.steps = true;
  return { line, steps: `<ol start="${Math.max(1, a.stepCount - a.recent.length + 1)}">${a.recent.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` };
}

const verdictTone = (label: string) =>
  label === "Error" ? "bad" : label === "Needs you" || label === "Disputed" || label === "Stale" ? "warn" : label === "Done" ? "ok" : "mut";

/**
 * The agent's canvas inside its card: verdict, BLUF, steps strip with the Now row. `compact` is what a grouped list shows;
 * the full embed card (agent-canvas `/api/fm/card`) sits in a "Full canvas" fold, loaded when the task is opened or focused.
 * `full` (a Needs-you card) shows the whole canvas open once loaded, BLUF uncut, in place of the compact strip.
 * `away` (the crew's host is offline): the verdict is dated, as it is only what was last seen.
 */
export function canvasStrip(s: FmSummary, hasCard: boolean, full = false, away = false): CanvasStrip {
  const total = Math.min(s.steps.total, 24);
  const done = s.steps.total > 24 ? Math.round((s.steps.done / s.steps.total) * 24) : s.steps.done;
  return {
    agentId: s.agentId,
    verdict: { label: s.verdict.label, tone: verdictTone(s.verdict.label) },
    ...(away ? { away } : {}),
    flags: s.verdict.flags.map((f) => ({ text: steadyFlag(f.text), title: f.signal })),
    auto: !!s.auto,
    bluf: s.bluf ? linkLine(s.bluf, full ? Infinity : 280).html : "",
    ...(s.steps.total
      ? { steps: { done: s.steps.done, total: s.steps.total, segs: total, on: done, now: s.steps.current ? cut(s.steps.current, 100) : "" } }
      : {}),
    whole: full,
    hasFull: hasCard,
  };
}
const canvasSlot = (card: string) => `<div class="cv-f acv">${linkBluf(steadyCard(card))}</div>`;

/** The canvas block of a loaded card, as the browser draws it. */
export function canvasFragment(s: FmSummary, card?: string, full = false, away = false): string {
  return draw.fdCanvas(canvasStrip(s, !!card, full, away), { S: {}, held: true, body: { slots: card ? { canvas: canvasSlot(card) } : {}, css: "" } });
}

/**
 * The crew's own canvas questions that no curated ask mirrors yet: raw, clickable at once, and still delivered through the
 * first mate (their buttons use the option-click path, target `t-<task>#c-<id>`). A pick waits as "sent to the first mate".
 */
function rawAsks(t: Task, s: FmSummary, comments: TrailComment[], now: Date, activeSince?: string | null, away?: string, rt?: Rt): RawAsk[] {
  const out: RawAsk[] = [];
  for (const a of s.openAsks) {
    if (t.asks.some((x) => x.ref?.block === a.id)) continue; // curated: the registry ask above is the one to answer
    const clicked = clickedPick(t.id, a.id, comments, activeSince);
    const picked = a.pending ?? clicked;
    const name = t.title || t.intent || t.id;
    const safe = SAFE_ASK.test(a.id) && a.options.length >= 2;
    // say why there are no buttons, and link the canvas itself (the card's "Open canvas" link may sit far below)
    const why =
      a.options.length < 2
        ? `this question has ${a.options.length === 1 ? "only one option" : "no options"}`
        : `its id “${cut(a.id, 40)}” is not one the page can carry in a button`;
    const trail = picked === undefined ? trailOf(comments, `t-${t.id}#c-${a.id}`, now) : undefined;
    out.push({
      id: a.id,
      tag: picked !== undefined ? "Sent to the first mate" : "Uncurated · from the crew",
      text: inline(a.question),
      blocking: !!a.blocking,
      name,
      url: s.url,
      ...(picked !== undefined ? { picked } : {}),
      ...(safe ? {} : { noButtons: why }),
      options: safe ? a.options.map((o, k) => ({ id: `o-${t.id}-c-${a.id}-${k + 1}`, value: o.value, label: o.label })) : [],
      ...(away ? { away } : {}),
      ...(trail ? { trail } : {}),
      ...(rt && safe && picked === undefined ? { rt } : {}),
    });
  }
  return out;
}

const DAY_MS = 24 * 3600 * 1000;

/** Where a comment stands: sending… / first mate has it / answered (from the inbox flags). "Late" is the browser's call. */
const chipOf = (c: { delivered: boolean; answered: boolean; route?: string }): Chip =>
  c.route === "crew" ? (c.delivered ? "crew" : "send") : c.answered ? "answered" : c.delivered ? "has" : "send";
export function chipHtml(c: { at: string; delivered: boolean; answered: boolean }, _now: Date): string {
  return draw.fdChip(chipOf(c));
}

/**
 * The captain's comment trail for one target: latest comment, a count, and where it stands. Exactly the comments on
 * `target`, plus any `also` accepts (a card also shows the comments on asks that are no longer open).
 */
export function trailOf(all: TrailComment[], target: string, now: Date, also?: (c: TrailComment) => boolean): Trail | undefined {
  const mine = all.filter((c) => (c.target === target || also?.(c)) && (!c.answered || now.getTime() - Date.parse(c.at) < DAY_MS));
  if (!mine.length) return undefined;
  const last = mine.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));
  const d = new Date(last.at);
  const said = last.choice
    ? last.stale
      ? `clicked <b>${esc(cut(last.choice.option, 100))}</b> <span class="tr-stale">(that question was already closed, so it was not applied)</span>`
      : `picked <b>${esc(cut(last.choice.option, 100))}</b>`
    : `“${esc(cut(last.text.replace(/\s+/g, " ").trim(), 100))}”`;
  return { time: isNaN(d.getTime()) ? "" : ` · ${pad(d.getHours())}:${pad(d.getMinutes())}`, said, count: mine.length, chip: chipOf(last) };
}
export const trailHtml = (all: TrailComment[], target: string, now: Date, also?: (c: TrailComment) => boolean): string =>
  draw.fdTrail(trailOf(all, target, now, also));

/**
 * The recap strip at the top of a card the captain is coming back to (Needs you, With the first mate, Done): what they asked and
 * what the crew did, as the crew wrote it in the canvas's recap block (the embedded canvas leaves that block out). When the
 * captain commented after the crew last wrote, the strip shows that comment and says it is not acted on yet instead of pairing
 * an old answer with a new request. Nothing when the crew wrote no recap.
 */
export function recapStrip(
  t: Task,
  group: GroupKey,
  recap: Recap | null | undefined,
  crewAt: number | null | undefined,
  comments: TrailComment[],
  _now: Date,
): { strip?: RecapStrip; consumes?: string } {
  if (!recap || (group !== "you" && group !== "fm" && group !== "done")) return {};
  const mine = comments.filter((c) => (c.target === `t-${t.id}` || c.target.startsWith(`t-${t.id}#`)) && !c.stale && !(c.choice && !c.choice.option));
  const last = mine.reduce<TrailComment | undefined>((a, b) => (!a || Date.parse(b.at) >= Date.parse(a.at) ? b : a), undefined);
  const newer = !!last && !!crewAt && Date.parse(last.at) > crewAt;
  const hm = (ms: number) => {
    const d = new Date(ms);
    return isNaN(d.getTime()) ? "" : ` · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const row = (k: string, v: string, full: string, chip?: Chip) => ({ k, v, full, ...(chip ? { chip } : {}) });
  if (newer && last) {
    const said = last.choice ? `picked ${last.choice.option}` : last.text.replace(/\s+/g, " ").trim();
    return {
      strip: {
        isNew: true,
        rows: [
          row(`You asked${hm(Date.parse(last.at))}`, esc(cut(said, 200)), said, chipOf(last)),
          row(
            "Crew did",
            `<i>Not acted on yet</i> · ${group === "done" ? "the crew had finished" : last.route === "crew" ? "with the crew" : group === "fm" ? "with the first mate" : "waiting on the first mate"}`,
            "",
          ),
        ],
      },
      consumes: last.target === `t-${t.id}` ? last.id : undefined,
    };
  }
  const line = (k: string, v: string) => {
    const l = linkLine(v, 200);
    return row(k, l.html, l.text);
  };
  return { strip: { isNew: false, rows: [line("You asked", recap.asked), line(`Crew did${crewAt ? hm(crewAt) : ""}`, recap.did)] } };
}

type Ctx = {
  byId: Map<string, Task>;
  unblocks: Map<string, string[]>;
  agents: Record<string, AgentView>;
  o: RenderOpts;
  comments: TrailComment[];
  stages: Map<string, Stage>;
  canvas?: CanvasData;
};

/**
 * An ask's context repeats the ask text when it came from a longer text (the first sentence, bold or not). Show it once:
 * drop that leading sentence from the displayed context. The stored context file is not changed.
 */
export function contextBody(text: string, md: string): string {
  const want = text.replace(/\s+/g, " ").trim();
  let i = 0,
    j = 0;
  while (j < want.length && i < md.length) {
    if (md[i] === "*") {
      i++;
      continue;
    }
    if (/\s/.test(md[i]) && /\s/.test(want[j])) {
      while (i < md.length && /\s/.test(md[i])) i++;
      j++;
      continue;
    }
    if (md[i] !== want[j]) return md;
    i++;
    j++;
  }
  if (j < want.length) return md;
  const rest = md.slice(i);
  // the first sentence ended inside a bold span ("**BLUF: a. b.**"): the rest of that span stays bold
  const tail = rest.replace(/^\s+/, "");
  if (/^\*\*(\s|$)/.test(tail)) return tail.replace(/^\*\*\s*/, "").replace(/^\s+/, ""); // the span closed right after the sentence
  return ((tail.match(/\*\*/g) ?? []).length % 2 === 1 ? "**" : "") + tail;
}

const NOTES_MARK = "\n\n## Notes\n\n";
/** A done card with a brief and notes: the brief is the body, the notes sit in a collapsed <details>. */
function cardHtml(t: Task): string {
  const i = t.card.indexOf(NOTES_MARK);
  if (i < 0) return markdown(t.card);
  return `${markdown(t.card.slice(0, i))}<details class="cnotes" id="n-${esc(t.id)}"><summary>Notes</summary>${markdown(t.card.slice(i + NOTES_MARK.length))}</details>`;
}

/** Removes the `<div class="${cls}"…>` element (balanced, nested divs counted) from `html`; the rest is returned untouched. */
function dropDiv(html: string, cls: string): string {
  const at = html.indexOf(`<div class="${cls}`);
  if (at < 0) return html;
  const tag = /<(\/?)div\b/g;
  tag.lastIndex = at;
  for (let depth = 0, m: RegExpExecArray | null; (m = tag.exec(html));) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(0, at) + html.slice(html.indexOf(">", m.index) + 1);
  }
  return html;
}

/**
 * Splits a `canvas.final.html` snapshot (canvas-cmd.ts) into the stylesheet and the canvas body, without the run chrome the
 * snapshot froze in (the status line and the title row repeat the card's own header). Undefined when it is not that shape.
 */
export function snapshotParts(doc: string): { css: string; body: string } | undefined {
  const css = /<style>([\s\S]*?)<\/style>/.exec(doc)?.[1];
  const at = doc.indexOf('<div class="cv-snap acv">');
  const end = doc.lastIndexOf("</div>\n</body>");
  if (css === undefined || at < 0 || end < at) return undefined;
  const body = dropDiv(dropDiv(doc.slice(at + '<div class="cv-snap acv">'.length, end), "statusline"), "trow").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  // the page and wrapper rules (body, .cv-snap) belong to the standalone document, not to the card
  const scoped = css
    .replace(/(?<=^|\})\s*(?:body|\.cv-snap)\s*\{[^}]*\}/g, "")
    .replace(/@import[^;]*;/gi, "")
    .trim();
  return { css: scoped, body: linkBluf(body) };
}

/**
 * The final canvas snapshot of a finished task, set inline like a running canvas: natural height, the deck's tokens (`.cv-f`),
 * no frame. Its stylesheet is scoped under `.acv` and travels with the card's body. A snapshot that is not the expected
 * shape falls back to a sandboxed frame.
 */
const finalCanvas = (t: Task, css: Set<string>, label = "Final canvas"): string => {
  const parts = snapshotParts(t.canvasFinal);
  if (!parts) return `<iframe class="cv-final" title="${label}" sandbox srcdoc="${esc(t.canvasFinal)}"></iframe>`;
  if (parts.css) css.add(parts.css);
  return `<div class="cv-f cv-fin acv">${parts.body}</div>`;
};

/** A done task whose card the captain can mark read: it has a non-empty card.md. */
export const markable = (t: Task): boolean => t.card.trim() !== "";

/** One task as data: the card the list shows and the inside that travels when it is opened. */
function row(t: Task, group: GroupKey, ctx: Ctx, attn: string | undefined): { card: Card; body: Body } {
  const title = t.title || t.intent || t.id;
  const st = ctx.stages.get(t.id)!;
  const aid = st.agentId;
  const done = group === "done";
  const slots: Record<string, string> = {};
  const css = new Set<string>();
  // the agent's canvas, when agent-canvas has one for it: the card shows it under the stage line and answers its raw asks
  // an auto canvas (drawn from the timeline, nothing written) never outranks the crew's saved snapshot
  const live = done || !aid ? undefined : ctx.canvas?.summaries[aid];
  const sum = live?.auto && t.canvasFinal ? undefined : live;
  const curAgent = currentAgent(ctx.o.labeled?.[t.id] ?? []);
  const crew = ctx.o.labeled?.[t.id]?.find((x) => x.id === aid);
  // a finished task keeps its host name, but nothing on it waits for that host
  const away = group === "done" ? undefined : crew?.hostOffline;
  // direct lane: whoever asked gets the pick. A crew's canvas question goes to the crew, a first-mate ask to the first mate; Shift flips it
  const crewNow = !done ? crewStateOf(curAgent) : undefined;
  const raw = sum ? rawAsks(t, sum, ctx.comments, ctx.o.now, activeSinceOf(curAgent), away?.label, crewNow && routeFor("canvas-pick", crewNow)) : [];
  const rawTargets = new Set((sum?.openAsks ?? []).filter((a) => !t.asks.some((x) => x.ref?.block === a.id)).map((a) => `t-${t.id}#c-${a.id}`));
  const recapSum = done ? undefined : sum;
  // an open card whose crew is gone (archived, no live canvas) shows the snapshot taken when the ask was made, like a done card does
  const snapOnly = !done && !sum && !!t.canvasFinal;
  const strip =
    done || snapOnly
      ? recapStrip(t, group, t.canvasRecap, t.canvasFinalAt, ctx.comments, ctx.o.now)
      : recapStrip(t, group, recapSum?.recap, recapSum?.updatedAt, ctx.comments, ctx.o.now);
  // one long explanation per card: when a crew canvas is on it, the first mate's context folds (a short note stays open)
  const hasCanvas = !!sum || !!t.canvasFinal;
  // card-level comments, plus comments on asks that are gone (an answered ask takes its own trail with it); the strip already shows a newer one
  const trail = trailOf(
    ctx.comments.filter((c) => c.id !== strip.consumes),
    `t-${t.id}`,
    ctx.o.now,
    (c) => c.target.startsWith(`t-${t.id}#`) && !t.asks.some((a) => c.target === `t-${t.id}#${a.id}`) && !rawTargets.has(c.target),
  );
  const card: Card = {
    id: t.id,
    group,
    failed: st.failed,
    title,
    lite: false,
    ...(crew?.host ? { host: crew.host } : {}),
    ...(aid ? { url: ctx.o.paseoAgentUrl(aid) } : {}),
    ...(attn ? { attn } : {}),
    // Done cards with a card.md carry the hash the read mark is keyed by (data-h) and a button.
    ...(done && markable(t) ? { read: cardHash(t.card) } : {}),
    ...(strip.strip ? { recap: strip.strip } : {}),
    ...(trail ? { trail } : {}),
  };
  if (sum) {
    const line = agentLine(t, group, aid ? ctx.agents[aid] : undefined, ctx.o, st, true);
    if (line.line) card.agent = line.line;
    const full = ctx.canvas?.cards[sum.agentId];
    card.canvas = canvasStrip(sum, !!full, group === "you", !!away);
    if (full) slots.canvas = canvasSlot(full);
  } else if (snapOnly) {
    card.final = "Crew canvas";
    slots.final = finalCanvas(t, css, "Crew canvas");
  }
  const asks: AskView[] = t.asks.map((a) => {
    const name = title;
    const options: Option[] | undefined = a.options?.length ? a.options.map((o, k) => ({ id: `o-${t.id}-${a.id}-${k + 1}`, value: o, label: o })) : undefined;
    const view: AskView = {
      id: a.id,
      form: "open",
      text: inline(a.text),
      name,
      ...(options ? { options } : {}),
      ...(options && crewNow ? { rt: routeFor("ask-pick", crewNow) } : {}),
    };
    const reply = { delivered: a.replyDelivered === true, answered: a.replyAnswered === true };
    if (a.repliedAt && a.replyChoice) Object.assign(view, { form: "choice", picked: a.replyChoice, chip: chipOf(reply) });
    else if (a.repliedAt && a.replyText !== undefined) {
      const d = new Date(a.repliedAt);
      Object.assign(view, {
        form: "replied",
        replyAt: isNaN(d.getTime()) ? "" : ` ${pad(d.getHours())}:${pad(d.getMinutes())}`,
        replyText: cut(a.replyText, 120),
        chip: chipOf(reply),
      });
    } else if (a.repliedAt) view.form = "followup"; // marked pending by the first mate (bin/page reply --followup), no comment to quote
    // the crew's canvas question this ask mirrors was answered or removed: nothing left to click, the first mate closes it
    else if (a.ref && sum && !sum.openAsks.some((x) => x.id === a.ref!.block)) view.form = "resolved";
    else {
      // a "BLUF: ..." text is its own label: no "Your call:" in front of it (no doubled colon), and it is the bold one-liner
      if (/^BLUF:/i.test(a.text)) view.bluf = true;
      const own = trailOf(ctx.comments, `t-${t.id}#${a.id}`, ctx.o.now); // this ask's own comments, right under it
      if (own) view.trail = own;
    }
    // an offline crew cannot get the answer yet; not said once the crew's own question is gone
    if (away && !(a.ref && sum && !sum.openAsks.some((x) => x.id === a.ref!.block))) view.away = away.label;
    const ctxMd = contextBody(a.text, a.contextMd);
    if (ctxMd.trim()) {
      // a note is short and open while the ask needs the captain; a full context is open only when there is no canvas to read instead
      // (the page remembers a collapse per browser)
      const waiting = group === "you" && !a.repliedAt;
      view.ctx = { note: !!a.note, open: waiting && (!!a.note || !hasCanvas) };
      slots[`ctx:${a.id}`] = `<div>${markdown(ctxMd)}</div>`;
    }
    return view;
  });
  if (asks.length) card.asks = asks;
  // asks the first mate already answered stay readable on the finished card
  if (done && t.answered?.length) {
    const boxes = t.answered
      .map((a) => {
        const ctxMd = contextBody(a.text, a.contextMd);
        const ans = a.text ? `<div class="ask asked">${inline(a.text)}</div>` : "";
        const detail = ctxMd.trim()
          ? `<details class="actx${a.note ? " note" : ""}" id="x-${esc(t.id)}-${esc(a.id)}"><summary>${a.note ? "First mate adds" : "Context"}</summary><div>${markdown(ctxMd)}</div></details>`
          : "";
        return ans || detail ? `<div class="askbox answered" id="a-${esc(t.id)}-${esc(a.id)}"><div class="ask-tag">Answered</div>${ans}${detail}</div>` : "";
      })
      .join("");
    if (boxes) {
      card.answered = true;
      slots.answered = boxes;
    }
  }
  if (sum) {
    if (raw.length) card.raw = raw;
    const app = ctx.o.paseoAppUrl?.(sum.agentId);
    card.links = { canvas: sum.url, paseo: ctx.o.paseoAgentUrl(sum.agentId), ...(app ? { app } : {}) };
  } else {
    const line = agentLine(t, group, aid ? ctx.agents[aid] : undefined, ctx.o, st);
    if (line.line) card.endAgent = line.line;
    if (line.steps) slots.steps = line.steps;
  }
  if (!done && curAgent) {
    const cs = crewStateOf(curAgent);
    card.cm = cs.ok ? {} : { why: cs.why };
  }
  if (group === "blocked") card.blockedOn = t.blocked_on || "an outside dependency";
  const text = t.card.trim() ? cardHtml(t) : esc(t.notes);
  // a done task with a final canvas shows it expanded; the short card is the fallback when there is none, else it folds away
  if (done && t.canvasFinal) {
    card.final = "Final canvas";
    slots.final = finalCanvas(t, css);
    if (text) {
      card.cardFold = true;
      slots.card = `<div class="nt">${text}</div>`;
    }
  } else if (text) card.text = text;
  // a done card with a card.md keeps its notes in the same place; a report on disk is pointed at, not inlined
  if (done && t.card.trim() && t.notes.trim() && !t.card.includes(t.notes.trim())) {
    card.notes = true;
    slots.notes = markdown(t.notes);
  }
  const link = (id: string): Link => ({ id, title: ctx.byId.get(id)!.title || ctx.byId.get(id)!.intent || id });
  const dep = t.depends_on.filter((d) => ctx.byId.has(d)).map(link);
  const unb = (ctx.unblocks.get(t.id) ?? []).map(link);
  if (dep.length) card.after = dep;
  // `then` is the card's own field (the asks it waits on), not a promise hook
  // oxlint-disable-next-line unicorn/no-thenable
  if (unb.length) card.then = unb;
  const sheet = [...css]
    .map(scaleText)
    .join("\n")
    .replace(/<\/style/gi, "<\\/style");
  // Done and parked cards are one line until opened: LH has hundreds of them. Only a card that still asks something stays whole.
  if ((done || group === "parked") && !t.asks.length) {
    const { recap, trail: tr, ...rest } = card;
    // a request nobody acted on shows on the line itself; the settled recap is part of the inside
    const inside: Card = { ...rest, ...(recap && !recap.isNew ? { recap } : {}) };
    const body = { slots, css: sheet };
    const main = draw.fdRecap(inside.recap) + draw.fdInside(inside, { S: {}, held: true, body });
    const head: Card = {
      id: card.id,
      group,
      failed: card.failed,
      title,
      lite: true,
      ...(card.host ? { host: card.host } : {}),
      ...(card.url ? { url: card.url } : {}),
      ...(attn ? { attn } : {}),
      ...(card.read ? { read: card.read } : {}),
      ...(recap?.isNew ? { recap } : {}),
      ...(tr ? { trail: tr } : {}),
    };
    return { card: head, body: { slots: { main }, css: sheet } };
  }
  return { card, body: { slots, css: sheet } };
}

/** Tasks with an `order` come first, lowest first; the rest keep their incoming order (a stable sort). */
export function byOrder<T extends { order?: number }>(items: T[]): T[] {
  return items
    .map((x, i) => [x, i] as const)
    .sort(([a, i], [b, j]) => (a.order === undefined ? 1 : 0) - (b.order === undefined ? 1 : 0) || (a.order ?? 0) - (b.order ?? 0) || i - j)
    .map(([x]) => x);
}

/** Stage of every task the page shows (live ones from Paseo + intent, archive lines frozen), keyed by task id. */
export function stagesOf(
  model: ProjectModel,
  agents: Record<string, AgentView>,
  o: { now: Date; labeled?: RenderOpts["labeled"]; canvas?: CanvasData; stalled?: RenderOpts["stalled"] },
): Map<string, Stage> {
  const out = new Map<string, Stage>();
  const so = { ...o, comments: model.comments };
  for (const t of model.archive) out.set(t.id, stageOf(t, false, so));
  for (const t of model.tasks)
    out.set(
      t.id,
      stageOf(t, true, so, (id) => agents[id]),
    );
  return out;
}

function projectView(model: ProjectModel, agents: Record<string, AgentView>, o: RenderOpts): { view: ProjectView; attention: Attention } {
  const liveIds = new Set(model.tasks.map((t) => t.id));
  const archive = model.archive.filter((t) => !liveIds.has(t.id)).reverse(); // newest first
  const all = [...model.tasks, ...archive];
  const byId = new Map(all.map((t) => [t.id, t]));
  const unblocks = new Map<string, string[]>();
  for (const t of all) for (const d of t.depends_on) unblocks.set(d, [...(unblocks.get(d) ?? []), t.id]);
  const stages = stagesOf(model, agents, o);
  const ctx: Ctx = { byId, unblocks, agents, o, comments: model.comments, stages, canvas: o.canvas };

  const buckets: Record<GroupKey, { t: Task; g: GroupKey }[]> = { you: [], fm: [], running: [], blocked: [], next: [], parked: [], done: [] };
  for (const t of model.tasks) buckets[stages.get(t.id)!.group].push({ t, g: stages.get(t.id)!.group });
  for (const t of archive) buckets.done.push({ t, g: "done" });
  // Done: most recently updated (lastEvent) first, live and archived together. An explicit `order` on a live task still pins it
  // ahead of the rest in any group. An archive line's `order` is ignored: it is the position the task had in a group of the
  // hand-run page it was migrated from, and would otherwise pin every migrated task above all newer finished work.
  buckets.done.sort((a, b) => b.t.updatedMs - a.t.updatedMs);
  // Parked: most recently parked (`since`, set when the state changed) first; an explicit `order` still pins a live task.
  buckets.parked.sort((a, b) => b.t.updatedMs - a.t.updatedMs);
  const archivedIds = new Set(archive.map((t) => t.id));
  for (const k of Object.keys(buckets) as GroupKey[])
    buckets[k] = byOrder(buckets[k].map((x) => ({ ...x, order: archivedIds.has(x.t.id) ? undefined : x.t.order }))).map(({ t, g }) => ({ t, g }));

  const busy = GROUPS.filter(([k]) => k !== "done")
    .flatMap(([k]) => buckets[k])
    .filter(({ t }) => {
      const a = stages.get(t.id)?.agentId;
      return a && ACTIVE.has(agents[a]?.status ?? "") && !o.labeled?.[t.id]?.find((x) => x.id === a)?.hostOffline;
    }).length;
  // What the browser tab says: the Needs-you count, the attention keys, and the keys the captain last saw (see attention.ts).
  // No stored "seen" yet (first render) means nothing is new: the runtime seeds it from these keys.
  const attention = attentionOf(model, all, stages, o.canvas);
  const cards: ProjectView["cards"] = {},
    bodies: ProjectView["bodies"] = {};
  for (const [k] of GROUPS)
    for (const { t, g } of buckets[k]) {
      const r = row(t, g, ctx, attention.keys[`t-${t.id}`]);
      cards[t.id] = r.card;
      bodies[t.id] = r.body;
    }
  // trails of the page and the sections sit outside the task list (the page file is not rewritten per comment)
  const trails: Record<string, string> = {};
  for (const k of ["page", ...model.sections.map((s) => s.name)]) {
    const h = trailHtml(model.comments, k, o.now);
    if (h) trails[k] = h;
  }
  const view: ProjectView = {
    globals: {
      banner: o.banner ?? null,
      busy,
      canvasDown: o.canvas?.status === "down",
      attention: { n: attention.needsYou, title: model.title, ...(attention.keys.page ? { page: attention.keys.page } : {}) },
      trails,
    },
    groups: GROUPS.filter(([k]) => buckets[k].length).map(([k, label]) => ({ k, label, ids: buckets[k].map((x) => x.t.id) })),
    cards,
    bodies,
    css: o.canvas?.css ? scaleText(o.canvas.css) : "",
  };
  return { view, attention };
}

function renderSection(model: ProjectModel, name: string): string {
  const s = model.sections.find((x) => x.name === name)!;
  const title = model.sectionTitles[name] ?? DEFAULT_TITLES[name] ?? titleCase(name);
  const body = s.kind === "html" ? s.content : markdown(s.content);
  const slot = `<div class="trail-slot" data-trail-slot="${esc(name)}"></div>`;
  if (model.collapsedSections.includes(name)) {
    // the subtitle is trusted HTML written by the first mate (project.json sectionSubtitles), e.g. "· 19 commits, local only"
    const sub = model.sectionSubtitles[name];
    return `<details class="sec" id="${esc(name)}" data-section="${esc(name)}"><summary><h2>${esc(title)}</h2>${sub ? ` <span class="m">${sub}</span>` : ""}</summary>\n${slot}\n${body}\n</details>`;
  }
  return `<section id="${esc(name)}" data-section="${esc(name)}"><h2>${esc(title)}</h2>\n${slot}\n${body}\n</section>`;
}

/** The signature a page file was written with (render.ts embeds it right after the doctype); "" for a file without one. */
export function pageSigOf(head: string): string {
  return /<!--fd-sig:([0-9a-f]{40})-->/.exec(head)?.[1] ?? "";
}

export const STALE_TEXT = "This page stopped updating. Your comments may not reach the first mate until it's fixed (the first mate can run bin/page heal).";

export function renderProject(model: ProjectModel, agents: Record<string, AgentView>, opts: RenderOpts): Rendered {
  const { view, attention } = projectView(model, agents, opts);
  const names = model.sections.map((s) => s.name);
  const nav = [
    `<a href="#tasks">Tasks</a>`,
    ...names.map((n) => `<a href="#${esc(n)}">${esc(model.sectionTitles[n] ?? DEFAULT_TITLES[n] ?? titleCase(n))}</a>`),
  ].join("");
  // The page file holds the frame only: no task, no stamp, no banner. Everything that moves arrives from the deck's server,
  // so the file is the same bytes for as long as its frame is, and a plugin restart has no reason to rewrite it.
  const shell = (sig: string) => `<!doctype html>
<!--fd-sig:${sig}-->
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(model.title)} · status</title>
<style>
${CSS}
</style>
</head><body>
<!-- the task navigator: data-lavish-action keeps its clicks working in Lavish's annotate mode -->
<aside class="tn" id="tn" aria-label="Tasks by stage" data-lavish-action hidden><div class="tn-spine"><button class="tn-tg" id="tn-open" type="button" aria-expanded="false" aria-controls="tn-full" aria-label="Show task titles" title="Show task titles">${svg(ICON.panelOpen)}</button><button class="tn-tg tn-fx" type="button" aria-pressed="false" aria-label="Focus view: show only the selected task" title="Focus view: show only the selected task">${svg(ICON.focus)}</button><div class="tn-bds" id="tn-bds"></div></div><div class="tn-full" id="tn-full"><div class="tn-top"><button class="tn-tg" id="tn-close" type="button" aria-expanded="true" aria-controls="tn-full" aria-label="Fold the task list" title="Fold the task list">${svg(ICON.panelClose)}</button><b>Tasks</b><button class="tn-tg tn-fx" type="button" aria-pressed="false" aria-label="Focus view: show only the selected task" title="Focus view: show only the selected task">${svg(ICON.focus)}</button></div><div class="tn-fl" id="tn-fl"></div></div></aside>
<div class="tn-fly" id="tn-fly" role="region" aria-label="Stage titles" data-lavish-action hidden></div>
<div class="tn-back" id="tn-back" data-lavish-action hidden></div>
<div class="tn-sheet" id="tn-sheet" role="dialog" aria-modal="true" aria-label="Tasks by stage" data-lavish-action hidden><div class="tn-sb" id="tn-sl"></div><div class="tn-sf"><button class="tn-fx tn-fxl" type="button" aria-pressed="false">${svg(ICON.focus)}<span>Focus view</span></button><button class="tn-sx" id="tn-sx" type="button">Close</button></div></div>
<main>
<h1>${esc(model.title)}</h1>
<div class="sub">Kept current by the firstmate-deck plugin · last update <b data-slot="stamp"><span data-chg="long"></span></b>${opts.notifyUrl ? ` · <button type="button" id="fd-notify" data-lavish-action title="Notifications when a task needs you (set up once, in a new tab)">Notify me</button>` : ""}</div>
<p class="chan"><b>This page is our channel.</b> Comment on any card or block, then Send; the first mate answers here.</p>
<div class="trail-slot" data-trail-slot="page"></div>
<div class="banner b-bad" id="fd-stale" role="status" hidden>${esc(STALE_TEXT)}</div>
<div class="banner b-off" id="fd-conn" role="status" hidden></div>
<div data-slot="banner"></div>
<nav>${nav}</nav>
<button class="tn-bar" id="tn-bar" type="button" data-lavish-action aria-haspopup="dialog" aria-expanded="false" aria-controls="tn-sheet" hidden></button>

<h2 id="tasks">Tasks</h2>
<div class="m">Each task once: its state, its crew agent live, and what it depends on. Titles and “Open in Paseo” go to the agent in the Paseo web UI.</div>
<div class="tn-fbar" id="tn-fbar" role="status" data-lavish-action hidden></div>
<div id="live"><div class="m" id="fd-loading">Loading the tasks…</div></div>
${names.map((n) => renderSection(model, n)).join("\n")}
<script>
${navScript()}
${IDIOMORPH_SOURCE.replace(/<\/(script|body|head|html)/gi, "<\\/$1")}
${cardScript()}
${pageScript(model.project, opts.feed)}${opts.notifyUrl ? `\n${notifyPageSide(opts.notifyUrl)}` : ""}
</script>
</main></body></html>
`;
  // The signature is the frame (title, sections, CSS, scripts, the server's address): a task, agent or stage change does not
  // move it. Lavish reloads the page when the file is rewritten, so it must stay still while crews work.
  const signature = createHash("sha1").update(shell("")).digest("hex");
  // The signature is written into the file, so a restarted plugin can see the file on disk is already the right one.
  return { page: shell(signature), signature, attention, view };
}
