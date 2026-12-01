// The push: each open page holds one websocket (`/<project>/feed?k=<page key>`) on the deck's web server. A tab gets the
// project's index, then what moved, plus the insides of the tasks it says it holds. What each tab was last sent is a
// number, so a slow tab is never queued up: when its socket drains it gets one message with everything it missed.
// The key is written into the page file, so only someone who can open the page can read its data.
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Feed } from "./feed.ts";
import { cleanUi, type UiState } from "./marks.ts";
import { RECENT, type ProjectView } from "./view.ts";
import { acceptSocket, refuse, type WebSock } from "./ws.ts";

/** Above this many bytes still waiting to leave, a tab is sent nothing more until it drains. */
const FULL = 64 * 1024;
const PING_MS = 30_000;
const LOST_MS = 90_000;

type Tab = {
  ws: WebSock;
  project: string;
  /** Said hello; until then it is sent nothing. */
  ready: boolean;
  epoch: string;
  /** The feed number the tab has. */
  seq: number;
  want: string[];
  /** Body hash the tab holds (or has been sent), by task id. */
  have: Map<string, string>;
  sentAt: number;
  pingedAt: number;
};

export type HubOpts = {
  /** The key a project's page carries; null for a project that has no page. */
  key: (project: string) => string | null;
  /** A tab sent read marks: store them (and publish, so the other tabs get them). */
  marks: (project: string, ui: UiState) => void;
  log?: (m: string) => void;
};

const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))].slice(0, RECENT) : []);
const hashes = (v: unknown): [string, string][] =>
  v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string") : [];
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class FeedHub {
  /** A publish that finds a tab sent nothing for this long sends it a beat, so it knows the page is alive. */
  quietMs = 10_000;
  private feeds = new Map<string, Feed>();
  private tabs = new Set<Tab>();
  private opts: HubOpts;

  constructor(opts: HubOpts) {
    this.opts = opts;
  }

  /** How many tabs are connected (to one project, or in all). */
  count(project?: string): number {
    return [...this.tabs].filter((t) => !project || t.project === project).length;
  }

  /** The newest view and marks of a project: whatever moved goes to its tabs. */
  publish(project: string, view: ProjectView, ui: UiState, now = new Date()): void {
    let feed = this.feeds.get(project);
    if (!feed) this.feeds.set(project, (feed = new Feed()));
    feed.update(view, ui, now);
    const at = Date.now();
    for (const tab of [...this.tabs]) {
      if (tab.project !== project || !tab.ready) continue;
      this.flush(tab);
      if (at - tab.sentAt >= this.quietMs) this.send(tab, { t: "beat", seq: tab.seq });
      if (tab.pingedAt && tab.ws.heard < tab.pingedAt) {
        if (at - tab.pingedAt > LOST_MS) tab.ws.drop();
      } else if (at - tab.pingedAt >= PING_MS) {
        tab.pingedAt = at;
        tab.ws.ping();
      }
    }
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let project = "",
      given = "";
    try {
      const url = new URL(req.url ?? "", "http://deck");
      project = /^\/([a-z0-9][a-z0-9-]*)\/feed$/.exec(url.pathname)?.[1] ?? "";
      given = url.searchParams.get("k") ?? "";
    } catch {
      /* refused below */
    }
    const key = project ? this.opts.key(project) : null;
    if (!key || !same(given, key)) return refuse(socket, 403);
    const ws = acceptSocket(req, socket, head);
    if (!ws) return;
    const tab: Tab = { ws, project, ready: false, epoch: "", seq: 0, want: [], have: new Map(), sentAt: Date.now(), pingedAt: 0 };
    this.tabs.add(tab);
    ws.onClose = () => void this.tabs.delete(tab);
    ws.onDrain = () => this.flush(tab);
    ws.onText = (text) => {
      try {
        this.heard(tab, JSON.parse(text));
      } catch (e) {
        this.opts.log?.(`feed ${project}: ${(e as Error).message}`);
        ws.drop();
      }
    };
  }

  stop(): void {
    for (const tab of [...this.tabs]) tab.ws.drop();
    this.feeds.clear();
  }

  private heard(tab: Tab, m: any): void {
    if (m?.t === "marks") return this.opts.marks(tab.project, cleanUi(m));
    if (m?.t !== "hello" && m?.t !== "want") throw new Error("unknown message");
    const want = ids(m.want);
    // a body sent but not yet arrived is not in the tab's `have`: keep what we know for ids it still wants
    const have = new Map<string, string>(m.t === "want" ? [...tab.have].filter(([id]) => want.includes(id) && tab.want.includes(id)) : []);
    for (const [id, h] of hashes(m.have)) if (want.includes(id)) have.set(id, h);
    tab.want = want;
    tab.have = have;
    if (m.t === "hello") {
      tab.ready = true;
      tab.epoch = typeof m.epoch === "string" ? m.epoch : "";
      tab.seq = Number.isInteger(m.seq) ? m.seq : 0;
    }
    this.flush(tab);
  }

  /** Send what the tab is missing, as far as its socket has room. */
  private flush(tab: Tab): void {
    const feed = this.feeds.get(tab.project);
    if (!feed || !tab.ready || tab.ws.pending > FULL) return;
    const msg = feed.since(tab.epoch === feed.epoch ? tab.seq : 0);
    if (msg) {
      tab.epoch = msg.epoch;
      tab.seq = msg.seq;
      this.send(tab, msg);
    }
    for (const id of tab.want) {
      if (tab.ws.pending > FULL) return;
      const b = feed.body(id);
      if (!b || tab.have.get(id) === b.hash) continue;
      tab.have.set(id, b.hash);
      this.send(tab, { t: "body", id, hash: b.hash, slots: b.slots, css: b.css });
    }
  }

  private send(tab: Tab, msg: object): void {
    tab.sentAt = Date.now();
    tab.ws.send(JSON.stringify(msg));
  }
}
