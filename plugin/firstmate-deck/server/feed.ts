// One page's data, numbered. Every update that moves something gets the next number, and each piece remembers the number
// it last moved at, so "what moved since N" is answered from the current data: a tab that missed any number of updates (a
// slow link, a closed socket) catches up in one message, and only the pieces that moved travel. Pure: no I/O.
import { createHash, randomBytes } from "node:crypto";
import type { UiState } from "./marks.ts";
import type { DeltaMsg, ProjectView, SnapMsg } from "./view.ts";

type At<T> = { v: T; json: string; at: number };
export type HeldBody = { hash: string; slots: Record<string, string>; css: string };

export class Feed {
  /** Names this run of the deck: a number from another epoch means nothing here. */
  readonly epoch = randomBytes(6).toString("hex");
  seq = 0;
  private at = "";
  private cards = new Map<string, At<ProjectView["cards"][string]>>();
  private gone = new Map<string, number>();
  private bodies = new Map<string, HeldBody>();
  private globals?: At<ProjectView["globals"]>;
  private groups?: At<ProjectView["groups"]>;
  private css?: At<string>;
  private o = new Map<string, At<number>>();
  private r = new Map<string, At<string>>();
  private seen?: At<UiState["s"]>;

  /** Take the newest view and marks. True when anything moved (the number then grows by one). */
  update(view: ProjectView, ui: UiState, now = new Date()): boolean {
    const next = this.seq + 1;
    let moved = false;
    const take = <T>(had: At<T> | undefined, v: T): At<T> => {
      const json = JSON.stringify(v) ?? "";
      if (had && had.json === json) return had;
      moved = true;
      return { v, json, at: next };
    };
    this.globals = take(this.globals, view.globals);
    this.groups = take(this.groups, view.groups);
    this.css = take(this.css, view.css);
    for (const [id, card] of Object.entries(view.cards)) {
      this.cards.set(id, take(this.cards.get(id), card));
      this.gone.delete(id);
    }
    for (const id of [...this.cards.keys()])
      if (!view.cards[id]) {
        this.cards.delete(id);
        this.bodies.delete(id);
        this.gone.set(id, next);
        moved = true;
      }
    for (const [id, b] of Object.entries(view.bodies)) {
      const had = this.bodies.get(id);
      const hash = createHash("sha1")
        .update(JSON.stringify([b.slots, b.css]))
        .digest("hex")
        .slice(0, 12);
      if (had?.hash === hash) continue;
      this.bodies.set(id, { hash, slots: b.slots, css: b.css });
      moved = true;
    }
    // "last change" is about what the page shows: a read mark or a fold the captain moved does not count
    const shown = moved;
    for (const [k, v] of Object.entries(ui.o)) this.o.set(k, take(this.o.get(k), v));
    for (const [k, v] of Object.entries(ui.r)) this.r.set(k, take(this.r.get(k), v));
    if (ui.s) this.seen = take(this.seen, ui.s);
    if (moved) this.seq = next;
    if (shown) this.at = now.toISOString();
    return moved;
  }

  body(id: string): HeldBody | undefined {
    return this.bodies.get(id);
  }

  /** Everything (for a tab that has nothing, or a number this feed never gave). */
  private snapshot(): SnapMsg {
    const values = <T>(m: Map<string, At<T>>) => Object.fromEntries([...m].map(([k, x]) => [k, x.v]));
    return {
      t: "snap",
      epoch: this.epoch,
      seq: this.seq,
      at: this.at,
      globals: this.globals!.v,
      groups: this.groups!.v,
      cards: values(this.cards),
      css: this.css!.v,
      ui: { o: values(this.o), r: values(this.r), ...(this.seen ? { s: this.seen.v } : {}) },
    };
  }

  /** What a tab at number `from` is missing: null when nothing it shows moved, a snapshot when `from` is 0 or unknown. */
  since(from: number): SnapMsg | DeltaMsg | null {
    if (!this.seq) return null;
    if (from <= 0 || from > this.seq) return this.snapshot();
    const newer = <T>(m: Map<string, At<T>>): Record<string, T> => Object.fromEntries([...m].filter(([, x]) => x.at > from).map(([k, x]) => [k, x.v]));
    const d: DeltaMsg = { t: "delta", epoch: this.epoch, from, seq: this.seq, at: this.at };
    let any = false;
    const put = <K extends keyof DeltaMsg>(k: K, v: DeltaMsg[K]) => {
      d[k] = v;
      any = true;
    };
    if (this.globals!.at > from) put("globals", this.globals!.v);
    if (this.groups!.at > from) put("groups", this.groups!.v);
    if (this.css!.at > from) put("css", this.css!.v);
    const cards = newer(this.cards);
    if (Object.keys(cards).length) put("cards", cards);
    const gone = [...this.gone].filter(([, at]) => at > from).map(([id]) => id);
    if (gone.length) put("gone", gone);
    const o = newer(this.o),
      r = newer(this.r),
      s = this.seen && this.seen.at > from ? this.seen.v : undefined;
    if (Object.keys(o).length || Object.keys(r).length || s) put("ui", { o, r, ...(s ? { s } : {}) });
    return any ? d : null;
  }
}
