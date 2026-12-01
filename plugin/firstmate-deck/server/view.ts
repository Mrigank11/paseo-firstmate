// The data the deck sends a page: what the browser needs to draw the task list (view of the model, no HTML list), and the
// inside of each card, which travels only when a tab asks for it. Rich text (markdown, canvas fragments) is HTML the
// server made; the draw step (card-script.ts) is the only thing that places it. Nothing here may change as time passes:
// the browser writes every ticking word from timestamps.
import type { GroupKey } from "./stage.ts";
import type { UiState } from "./marks.ts";
import type { Banner } from "./render.ts";

export type Chip = "answered" | "has" | "send" | "crew";
/** Direct lane: where a pick on this row goes by default, where Shift sends it (absent when the crew cannot take it), and why the crew is not the answer. */
export type Rt = { to: "crew" | "fm"; alt?: "crew" | "fm"; why?: string };
/** The captain's latest comment on a target: `said` is rich text. */
export type Trail = { time: string; said: string; count: number; chip: Chip };
export type RecapRow = { k: string; v: string; full: string; chip?: Chip };
export type Recap = { isNew: boolean; rows: RecapRow[] };
export type Flag = { key: string; text: string; drift?: boolean; since?: number };
/** The task's agent line. `facts` are plain words; `since` is when a running agent started (the browser counts from it). */
export type AgentLine = {
  pill: [string, string];
  done?: boolean;
  stage?: string;
  flags: Flag[];
  who?: string;
  before?: string[];
  since?: number;
  after?: string[];
  url?: string;
  app?: string;
  cur?: string;
  steps?: boolean;
};
export type CanvasStrip = {
  agentId: string;
  verdict: { label: string; tone: string };
  flags: { text: string; title: string }[];
  auto: boolean;
  /** The crew's host is offline: the verdict is only what was last seen. */
  away?: boolean;
  /** Rich text (its links are anchors). */
  bluf: string;
  steps?: { done: number; total: number; segs: number; on: number; now: string };
  whole: boolean;
  hasFull: boolean;
};
export type Option = { id: string; value: string; label: string };
export type AskView = {
  id: string;
  form: "choice" | "replied" | "followup" | "resolved" | "open";
  text: string;
  bluf?: boolean;
  name: string;
  options?: Option[];
  picked?: string;
  replyAt?: string;
  replyText?: string;
  chip?: Chip;
  trail?: Trail;
  ctx?: { note: boolean; open: boolean };
  rt?: Rt;
  /** The name of the crew's offline host: the answer is saved, the crew gets it once the host is back. */
  away?: string;
};
export type RawAsk = {
  id: string;
  tag: string;
  text: string;
  blocking: boolean;
  name: string;
  picked?: string;
  url: string;
  /** Why the page cannot offer buttons (absent when it can). */
  noButtons?: string;
  options: Option[];
  trail?: Trail;
  away?: string;
  rt?: Rt;
};
export type Link = { id: string; title: string };

/** One task as the list shows it. A `lite` card (done or parked) carries its header only; its inside is `Body.slots.main`. */
export type Card = {
  id: string;
  group: GroupKey;
  failed: boolean;
  title: string;
  url?: string;
  lite: boolean;
  attn?: string;
  /** The other host the crew runs on, named beside the title. */
  host?: string;
  /** Done cards with a card.md: the hash a read mark is keyed by. */
  read?: string;
  recap?: Recap;
  trail?: Trail;
  agent?: AgentLine;
  canvas?: CanvasStrip;
  final?: string;
  asks?: AskView[];
  raw?: RawAsk[];
  links?: { canvas: string; paseo: string; app?: string };
  /** Direct lane: the line under the card (where a comment goes); `why` is set when the crew cannot take one. */
  cm?: { why?: string };
  endAgent?: AgentLine;
  blockedOn?: string;
  text?: string;
  cardFold?: boolean;
  notes?: boolean;
  answered?: boolean;
  after?: Link[];
  then?: Link[];
};
/** The inside of a card: server-made HTML by slot ("ctx:<ask>", "canvas", "final", "steps", "answered", "card", "notes", or "main" for a lite card) and the styles it needs. */
export type Body = { slots: Record<string, string>; css: string };

export type Globals = {
  banner: Banner | null;
  busy: number;
  canvasDown: boolean;
  attention: { n: number; title: string; page?: string };
  /** Comment trails of the page and its sections (outside the task list), by slot key. */
  trails: Record<string, string>;
};
export type GroupList = { k: GroupKey; label: string; ids: string[] };
export type ProjectView = { globals: Globals; groups: GroupList[]; cards: Record<string, Card>; bodies: Record<string, Body>; css: string };

export type SnapMsg = {
  t: "snap";
  epoch: string;
  seq: number;
  at: string;
  globals: Globals;
  groups: GroupList[];
  cards: Record<string, Card>;
  css: string;
  ui: UiState;
};
export type DeltaMsg = {
  t: "delta";
  epoch: string;
  from: number;
  seq: number;
  at: string;
  globals?: Globals;
  groups?: GroupList[];
  cards?: Record<string, Card>;
  gone?: string[];
  css?: string;
  ui?: Partial<UiState>;
};
export type BodyMsg = { t: "body"; id: string; hash: string; slots: Record<string, string>; css: string };

/** How many opened or focused tasks a tab keeps loaded. */
export const RECENT = 6;

/**
 * An agent-canvas card without what only the clock moves: the timers (a finished job keeps its exit code), the "active /
 * updated / N tool calls since" facts (a waiting lead stays), the running counts in its warnings and the revision number.
 * Two cards that differ only there are the same card, so nothing is sent for them.
 */
export function steadyCard(html: string): string {
  return html
    .replace(/(<span class="el(?: [^"]*)?">)([^<]*)<\/span>/g, (_, open: string, text: string) => {
      const kept = /^(?:exit -?\d+|killed|lost|failed)\b/.exec(text)?.[0];
      return kept ? `${open}${kept}</span>` : "";
    })
    .replace(/<div class="meta l2">(<b[^>]*>[^<]*<\/b>)?(?:<span[^>]*>[^<]*<\/span>)*<\/div>/g, (_, lead?: string) =>
      lead ? `<div class="meta l2">${lead}</div>` : "",
    )
    .replace(/(<div class="flag [a-z]+"><span[^>]*>[^<]*<\/span><span>)([^<]*)/g, (_, open: string, text: string) => open + steadyFlag(text))
    .replace(/ data-rev="\d+"/g, "");
}

/** agent-canvas's flag sentences count minutes and tool calls; the card says the same without the running count. */
export function steadyFlag(text: string): string {
  return text
    .replace(/^May be stale: \d+ tool calls? and \d+ min since the last update\.$/, "May be stale: no canvas update for a while.")
    .replace(/ has been running \d+ min,/, " has been running for a while,")
    .replace(/ \(\d+ tool calls?, \d+s since the last update\)/, "");
}
