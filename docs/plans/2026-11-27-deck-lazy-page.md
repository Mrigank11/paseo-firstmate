# Deck lazy page Implementation Plan

> **For agentic workers:** executed natively by one contributor crew (superpowers:executing-plans), test first for every task.

**Goal:** the deck page is a skeleton that loads a small task index, receives only changed tasks, and loads card insides only for tasks the captain opens or focuses (the last 6 kept), all pushed compressed by the deck's own server.

**Architecture:** the server turns the project model into data (`ProjectView`: globals, group order, one `Card` per task, one `Body` per task) and never writes the task list. A per-project `Feed` numbers every real change; a WebSocket on the deck's existing web server sends each tab the delta since the number it has, plus the bodies it asked for. The browser is the only writer of the list, the sidebar and the cards: it draws them from that data with its own state (folds, read marks, picks, the recent-six list) as inputs.

**Tech Stack:** TypeScript on Node (type stripping, no new runtime dependency), inline page scripts shipped as string constants (Paseo bundles the plugin), Idiomorph, Lavish 0.1.95, Playwright for the gate.

**Spec:** the `deck-page-lazy` plan canvas (option b chosen), `state/tasks/deck-page-lazy/canvas.final.tsx` in the first mate checkout, and this task's brief.

## Global Constraints

- The browser is the only writer of the task list and cards. The server sends data; the only server-made HTML is rich text inside fields (markdown, canvas fragments), placed by the draw step.
- The page loads a skeleton, then the index. Only changed tasks' cards move. Bodies (ask context, canvas, notes, steps, a finished card's inside) travel only for tasks opened or focused: at most 6, least recently used dropped.
- Ticking timers never count as changes.
- A plugin restart never rewrites the page file. While the deck is away the page keeps what it has and shows "Reconnecting"; a first visit shows the skeleton and the same state, never a blank page.
- No new files beside the page; the old `.live.js`, `.live.v.js` and `.d/` are removed.
- Compression is `permessage-deflate` (browsers refuse brotli over plain http).
- Data is served only with the page's key (`page.json` `feedKey`, embedded in the page file): the web server is open to the tailnet.
- Never touch live state: no `bin/page install`, no plugin reload, no Lavish 4387 or `~/.lavish-axi`, no push or merge. Scratch under `.isolated/deck-page-lazy-build/`, `TMPDIR=/home/mrigank/.i-t/deck-page-lazy-build`, one Chrome at most.

## Review Focus

- A change that arrives while the tab is behind (slow link, closed socket, restarted deck): the tab must end equal to a fresh load, with no change lost or applied twice.
- A restarted deck whose canvases have not arrived yet: cards must not lose their canvas strip.
- A body that arrives after its card moved group or was dropped from the recent six: it is ignored or placed correctly, never shown on the wrong card.
- A comment, link or sidebar click aimed at a card whose inside is not loaded: it loads, then scrolls.
- A tab asking with a wrong or missing key, an unknown project, or sending junk: refused or ignored, the deck keeps serving.

## File structure (plugin/firstmate-deck)

| File | Responsibility |
|---|---|
| `server/view.ts` (new) | Types of the data contract: `Card`, `Body`, `ProjectView`, feed messages. Steady canvas text (`steadyCard`, `steadyFlag`). |
| `server/render.ts` | `renderProject` returns `{ page, signature, attention, view }`; builds cards as data, never list HTML. |
| `server/feed.ts` (new) | `Feed`: numbering, change detection, delta since a number. Pure. |
| `server/ws.ts` (new) | Minimal RFC 6455 server socket with permessage-deflate. |
| `server/feed-server.ts` (new) | `FeedHub`: key check, per-tab cursor and body subscriptions, backpressure, heartbeat, marks over the socket. |
| `server/marks-server.ts` | Passes `upgrade` requests to the hub; the `/state` and `/asset` routes stay. |
| `server/card-script.ts` (new) | `CARD_JS`: pure draw functions (data + browser state -> HTML), data apply, recent-six list. |
| `server/page-script.ts` | Socket, reconnect, DOM reconcile, events. |
| `server/nav-script.ts` | Takes the navigator HTML from the page script; tells it which task is selected. |
| `server/runtime.ts` | Publishes views to the hub instead of writing files; holds back until canvases arrived after a restart. |
| `server/render-cli.ts` | Writes the skeleton page only. |
| `test/pagegate/*` | Slow link, data copy, gate server, measurement, gates. |

## Interfaces (the data contract)

```ts
// server/view.ts
export type Trail = { time: string; said: string; count: number; chip: Chip };
export type Chip = "answered" | "has" | "send";
export type Body = { slots: Record<string, string>; css: string };       // slot keys: "ctx:<ask id>", "answered:<ask id>", "canvas", "final", "card", "notes", "steps", "main"
export type Card = { id: string; group: GroupKey; title: string; /* header, strip, trail, agent line, compact canvas, asks with buttons, fold list, links */ };
export type Globals = { changedAt: string; banner: Banner | null; busy: number; canvasDown: boolean; attention: { n: number; title: string }; trails: Record<string, string>; sumNote: string };
export type GroupList = { k: GroupKey; label: string; ids: string[] };
export type ProjectView = { globals: Globals; groups: GroupList[]; cards: Record<string, Card>; bodies: Record<string, Body>; css: string };

// server/feed.ts
export class Feed { readonly epoch: string; seq: number;
  update(view: ProjectView, ui: UiState): boolean;            // true when anything moved; seq += 1 once per moving update
  since(from: number): SnapMsg | DeltaMsg | null;             // null when from === seq; a snapshot when from is 0 or ahead of seq
  body(id: string): { hash: string; slots: Record<string,string>; css: string } | undefined; }
// messages, server -> tab
type SnapMsg  = { t: "snap";  epoch: string; seq: number; globals: Globals; groups: GroupList[]; cards: Record<string, Card>; css: string; ui: UiState };
type DeltaMsg = { t: "delta"; epoch: string; from: number; seq: number; globals?: Globals; groups?: GroupList[]; cards?: Record<string, Card>; gone?: string[]; css?: string; ui?: Partial<UiState> };
type BodyMsg  = { t: "body"; id: string; hash: string; slots: Record<string,string>; css: string };
type BeatMsg  = { t: "beat"; seq: number };
// tab -> server
type Hello = { t: "hello"; epoch: string; seq: number; want: string[]; have: Record<string,string> };
type Want  = { t: "want"; want: string[]; have: Record<string,string> };
type Marks = { t: "marks"; o?: Record<string, number>; r?: Record<string,string>; s?: UiState["s"] };
```

Socket address: `ws://<page host>:<deck port>/<project>/feed?k=<key>`. At most `RECENT = 6` ids in `want`; the server ignores the rest.

## Tasks

### Task 1: gates first (`test/pagegate/`)
- [x] Slow link (`slowlink.ts`), data copy (`prepare.ts`), measurement (`measure.ts`); baseline on today's code.
- [ ] `gate.ts` rewritten on `lib.ts`, build-agnostic checks: `load` (<= 0.6 MB to first card), `idle` (<= 0.05 MB/min), `ticks` (<= 0.05 MB/min), `busy` (<= 0.5 MB/min with a focused running card), `changed` (one task changing for 30 s: <= 150 KB and no other card's element touched), `recovery` (data link cut over 50+ mixed changes: back to fresh-load equality with <= 0.4 MB), `correct` (existing fresh-load equality with focus view and folds open), `cache` (after opening 10 cards at most 6 hold a body; a held card's canvas refreshes on its own change, another card's change sends no body), `restart` (3 restarts: 0 frame reloads, "Reconnecting" shown while away, never blank, updates resume), `comment`, `open`, `canvas`.
- [ ] Run on today's code; record FAIL lines. Commit.

### Task 2: data instead of HTML (`view.ts`, `render.ts`, `card-script.ts`)
- Produces: `renderProject(...).view`, `CARD_JS` with `fdCardHtml(card, ui)`, `fdListHtml(model, ui)`, `fdNavHtml(model)`.
- [ ] Failing tests `test/view.test.ts`: a done card's body is not in its card; two renders two hours apart are identical; a canvas that differs only in `data-rev`, "N s ago" and "tool calls since" gives identical cards and bodies; a stale flag's counts do not move the card.
- [ ] Implement; move the existing render assertions onto `drawn(r)` (test helper: `fdListHtml` with every body loaded) so each old expectation is checked against the browser's drawing. Commit.

### Task 3: `feed.ts`
- [ ] Failing tests `test/feed.test.ts`: first `since(0)` is a snapshot; an unchanged `update` returns false and keeps `seq`; a one-card change gives a delta with only that card; a removed task is in `gone`; several updates between two `since` calls coalesce; `since` ahead of `seq` is a snapshot; ui changes send only changed keys.
- [ ] Implement. Commit.

### Task 4: `ws.ts`, `feed-server.ts`, marks server upgrade
- [ ] Failing tests with Node's own `WebSocket`: handshake and deflated round trip of a 300 KB message; wrong key refused; hello gets a snapshot then bodies for `want` only (max 6); an update pushes the delta and only changed wanted bodies; reconnect with the current epoch and seq gets just the missed delta; marks sent over the socket are stored and pushed to the other tab; junk frames close that tab only.
- [ ] Implement. Commit.

### Task 5: runtime publishes, page file is a skeleton
- [ ] Failing runtime tests: no `.live.js`/`.d` beside the page (stale ones removed); page file unchanged across a restart and across canvas css changes; nothing published until canvases arrived after a start (or 15 s); `feedKey` stable.
- [ ] Implement; `render-cli.ts` writes the skeleton only. Commit.

### Task 6: the page (`page-script.ts`, `nav-script.ts`)
- [ ] Failing browser tests (`flicker.test.ts` rewritten, plus recent-six and reconnect cases): morph keeps frames, folds, scroll, focus, selection; opening a 7th card empties the oldest; "Reconnecting" shows when the socket drops and the list stays; a missed range triggers one snapshot.
- [ ] Implement. Commit.

### Task 7: verify and demo
- [ ] Gate all PASS; `measure.ts` "after" table; plugin suite per file against main's known failures; one-off parity diff of old vs new drawing on the LH copy.
- [ ] Demo copy with live churn on the tailnet behind the slow-link switch.
