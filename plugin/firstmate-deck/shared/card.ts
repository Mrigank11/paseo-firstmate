// How the task list is drawn: pure functions from the deck's data (card-types.ts) and the browser's own state to HTML, plus
// the tab's model of that data. The page bundles this module (scripts/build-assets.mjs); the server imports the same module
// to draw the inside of a finished card, so there is one description of a card. No DOM here.
//
// The state a draw takes (X): S = open folds and preferences, R = read marks, Q = options just picked, held = this task is
// one of the recent six (its folds may be open), body = its inside once it arrived, focus = it is the focused task.
import { ICON, svg } from "./icons.ts";
import {
  RECENT,
  type AgentLine,
  type AskView,
  type Body,
  type Card,
  type CanvasStrip,
  type Chip,
  type DeltaMsg,
  type Flag,
  type Globals,
  type GroupKey,
  type GroupList,
  type Link,
  type RawAsk,
  type Recap,
  type Rt,
  type SnapMsg,
  type Trail,
  type UiState,
} from "./card-types.ts";

export type DrawState = {
  S: Record<string, unknown>;
  R?: Record<string, string>;
  Q?: Record<string, { opt: string }>;
  held: boolean;
  body: Body | null;
  focus?: boolean;
};
/** The tab's copy of the deck's data. */
export type Model = { epoch: string; seq: number; at: string; globals: Globals; groups: GroupList[]; cards: Record<string, Card>; css: string };

const ICONS = {
  you: svg(ICON.you),
  fm: svg(ICON.fm),
  running: svg(ICON.running),
  blocked: svg(ICON.blocked),
  next: svg(ICON.next),
  parked: svg(ICON.parked),
  done: svg(ICON.done),
  down: svg(ICON.down),
};
const MORE = svg(ICON.more);
const DOWN = `<span class="fl cv-down" title="agent-canvas could not be reached from the deck">canvas unavailable</span>`;

export function fdEsc(s: unknown): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}
// the page runs inside Lavish's sandboxed frame: a link without a target loads where it points in place of the page. Every
// link that leaves the page takes this (paseo:// ones too)
const NEW_TAB = ' target="_blank" rel="noopener noreferrer"';
// "Open in Paseo" (the web UI) and, when the app link is known, "app ↗" (the same agent in the Paseo app) kept beside it
function fdPaseo(url: string, app?: string): string {
  const web = '<a class="open" href="' + fdEsc(url) + '"' + NEW_TAB + ">Open in Paseo</a>";
  return app
    ? '<span class="open-pair">' + web + '<a class="app-open" href="' + fdEsc(app) + '"' + NEW_TAB + ' title="Open in the Paseo app">app ↗</a></span>'
    : web;
}
function fdAway(host?: string): string {
  if (!host) return "";
  const h = fdEsc(host);
  return '<div class="m away">' + h + " is offline: your answer is saved here. The crew can only get it once " + h + " is back.</div>";
}
function fdCut(s: unknown, n: number): string {
  const a = Array.from(String(s));
  return a.length > n ? a.slice(0, n - 1).join("") + "…" : String(s);
}
export function fdChip(c: Chip): string {
  return c === "answered"
    ? '<span class="st st-answered">answered</span>'
    : c === "has"
      ? '<span class="st st-has">first mate has it</span>'
      : c === "crew"
        ? '<span class="st st-crew">crew has it</span>'
        : '<span class="st st-send" data-late="10000">sending…</span>';
}
// direct lane: the route tag at the end of an option row (words, not colour alone); Shift held swaps it to the other side (page CSS)
function fdRt(rt?: Rt): string {
  if (!rt) return "";
  const side = (x: string) => (x === "crew" ? "→ crew" : "→ first mate");
  return (
    '<span class="rt rt-' +
    rt.to +
    '"' +
    (rt.alt ? ' data-alt="' + rt.alt + '"' : "") +
    '><span class="rt-n">' +
    fdEsc(side(rt.to) + (rt.why ? " · " + rt.why : "")) +
    "</span>" +
    (rt.alt ? '<span class="rt-s">' + side(rt.alt) + " · Shift</span>" : "") +
    "</span>"
  );
}
function fdCm(m?: { why?: string }): string {
  if (!m) return "";
  return (
    '<div class="cm">Comments here → <span class="rt rt-fm"><span class="rt-n">first mate</span></span> · ' +
    (m.why ? fdEsc(m.why) : "start with <b>@crew</b> to send to the crew") +
    "</div>"
  );
}
export function fdTrail(t?: Trail): string {
  if (!t) return "";
  return (
    '<div class="trail"><span class="tr-who">💬 You' +
    t.time +
    '</span><span class="tr-txt">' +
    t.said +
    "</span>" +
    (t.count > 1 ? '<span class="tr-n">' + t.count + " comments</span>" : "") +
    fdChip(t.chip) +
    "</div>"
  );
}
export function fdRecap(r?: Recap): string {
  if (!r) return "";
  return (
    '<div class="recap' +
    (r.isNew ? " rc-new" : "") +
    '">' +
    r.rows
      .map(
        (w) =>
          '<div class="rc-row"><span class="rc-k">' +
          w.k +
          '</span><span class="rc-v" title="' +
          fdEsc(w.full) +
          '">' +
          w.v +
          (w.chip ? fdChip(w.chip) : "") +
          "</span></div>",
      )
      .join("") +
    "</div>"
  );
}
function fdFlags(f: Flag[]): string {
  return f
    .map(
      (x) =>
        '<span class="fl' +
        (x.drift ? " fl-d" : "") +
        '" title="' +
        fdEsc(x.key) +
        '">' +
        (x.since ? fdEsc(x.text.replace(/\s*\d+ min$/, "")) + ' <span class="ck" data-ago="' + x.since + '"></span>' : fdEsc(x.text)) +
        "</span>",
    )
    .join("");
}
const WAIT = '<div class="m fd-wait">Loading…</div>';
// a fold whose content is part of the card's inside: shut and empty until the task is held, then open by choice or by default
function fdFold(cls: string, id: string, label: string, slot: string, def: boolean | undefined, X: DrawState, forced?: boolean): string {
  const open = X.held && (forced || (id in X.S ? !!X.S[id] : def));
  const inner = !X.held ? "" : X.body ? X.body.slots[slot] || "" : WAIT;
  return '<details class="' + cls + '" id="' + fdEsc(id) + '"' + (open ? " open" : "") + "><summary>" + label + "</summary>" + inner + "</details>";
}
function fdAgent(a: AgentLine | undefined, task: string, X: DrawState): string {
  if (!a) return "";
  const pill = '<div class="ag"><span class="pill p-' + a.pill[0] + '"><span class="dot"></span>' + fdEsc(a.pill[1]) + "</span>";
  const open = a.url ? fdPaseo(a.url, a.app) : "";
  if (a.done) return pill + (a.who ? '<span class="facts">' + fdEsc(a.who) + "</span>" : "") + fdFlags(a.flags) + open + "</div>";
  if (a.stage === undefined) return pill + fdFlags(a.flags) + "</div>";
  const facts = (a.before || [])
    .map(fdEsc)
    .concat(a.since ? ['<span class="ck" data-so="' + a.since + '"></span>'] : [], (a.after || []).map(fdEsc))
    .join(" · ");
  const head =
    pill + (a.stage ? '<span class="stg">' + fdEsc(a.stage) + "</span>" : "") + fdFlags(a.flags) + '<span class="facts">' + facts + "</span>" + open + "</div>";
  if (a.cur === undefined) return head;
  if (!a.steps) return head + '<div class="cur">' + fdEsc(a.cur) + "</div>";
  const id = "s-" + task;
  const isOpen = X.held && !!X.S[id];
  const inner = !X.held ? "" : X.body ? X.body.slots.steps || "" : WAIT;
  return (
    head +
    '<details class="stp" id="' +
    fdEsc(id) +
    '"' +
    (isOpen ? " open" : "") +
    '><summary class="cur">' +
    fdEsc(a.cur) +
    "</summary>" +
    inner +
    "</details>"
  );
}
export function fdCanvas(v: CanvasStrip | undefined, X: DrawState): string {
  if (!v) return "";
  const whole = v.whole && v.hasFull && X.held;
  const s = v.steps;
  let segs = "";
  if (s) for (let i = 0; i < s.segs; i++) segs += '<i class="' + (i < s.on ? "on" : i === s.on && s.now ? "now" : "") + '"></i>';
  const steps = s
    ? '<div class="cv-steps"><span class="cv-bar" aria-hidden="true">' +
      segs +
      '</span><span class="cv-n">' +
      s.done +
      "/" +
      s.total +
      " steps</span>" +
      (s.now ? '<span class="cv-now"><b>Now</b> ' + fdEsc(s.now) + "</span>" : "") +
      "</div>"
    : "";
  const compact =
    '<div class="cv-c"><div class="cv-top"><span class="cv-v cv-' +
    (v.away ? "mut" : v.verdict.tone) +
    '">' +
    (v.away ? "last seen: " : "") +
    fdEsc(v.verdict.label) +
    "</span>" +
    v.flags.map((f) => '<span class="fl" title="' + fdEsc(f.title) + '">' + fdEsc(f.text) + "</span>").join("") +
    (v.auto ? `<span class="fl" title="no canvas was written: this is the one agent-canvas drew from the agent's timeline">auto canvas</span>` : "") +
    "</div>" +
    (!whole && v.bluf ? '<div class="cv-bluf">' + v.bluf + "</div>" : "") +
    (whole ? "" : steps) +
    "</div>";
  return (
    '<div class="cv' +
    (v.hasFull ? " has-full" : "") +
    (whole ? " cv-whole" : "") +
    '">' +
    compact +
    (v.hasFull ? fdFold("cnotes cv-d", "cvd-" + v.agentId, "Full canvas", "canvas", v.whole, X, X.focus) : "") +
    "</div>"
  );
}
function fdButtons(opts: { id: string; value: string; label: string }[], task: string, ask: string, name: string, picked: string | undefined): string {
  return opts
    .map((o) => {
      const on = picked !== undefined && o.value === picked;
      return (
        '<button type="button" class="opt' +
        (on ? " on" : "") +
        '" id="' +
        fdEsc(o.id) +
        '" data-task="' +
        fdEsc(task) +
        '" data-ask="' +
        fdEsc(ask) +
        '" data-opt="' +
        fdEsc(o.value) +
        '" data-title="' +
        fdEsc(name) +
        '" aria-pressed="' +
        on +
        '"' +
        (picked !== undefined && !on ? " disabled" : "") +
        ">" +
        fdEsc(o.label) +
        "</button>"
      );
    })
    .join("");
}
// the buttons of one question; a pick this tab just made (Q) shows as sending until the deck's data says it arrived
function fdOpts(
  key: string,
  opts: { id: string; value: string; label: string }[],
  task: string,
  ask: string,
  name: string,
  picked: string | undefined,
  line: string,
  hint: string,
  X: DrawState,
  rt?: Rt,
): string {
  const q = picked === undefined && X.Q && X.Q[key] ? X.Q[key].opt : undefined;
  const p = q === undefined ? picked : q;
  const l = q === undefined ? line : "You picked " + fdEsc(q) + " · sending…";
  return (
    '<div class="opts" data-key="' +
    fdEsc(key) +
    '"' +
    (rt ? ' data-to="' + rt.to + '"' + (rt.alt ? ' data-alt="' + rt.alt + '"' : "") : "") +
    '><div class="opt-row">' +
    fdButtons(opts, task, ask, name, p) +
    (q === undefined ? fdRt(rt) + hint : "") +
    '</div><div class="pickline" role="status"' +
    (l ? "" : " hidden") +
    ">" +
    l +
    "</div></div>"
  );
}
function fdAsk(task: string, a: AskView, X: DrawState): string {
  const key = "ask-" + task + "-" + a.id;
  const asked = '<div class="ask asked">' + a.text + "</div>";
  let box = "";
  if (a.form === "choice") {
    const line = "You picked <b>" + fdEsc(a.picked) + "</b> · the first mate is applying it " + fdChip(a.chip!);
    box =
      asked +
      (a.options && a.options.some((o) => o.value === a.picked)
        ? fdOpts(key, a.options, task, a.id, a.name, a.picked, line, "", X)
        : '<div class="ask replied picked"><div class="pickline" role="status">' + line + "</div></div>");
  } else if (a.form === "replied")
    box = asked + '<div class="ask replied">You replied' + a.replyAt + ": “" + fdEsc(a.replyText) + "” · the first mate is on it " + fdChip(a.chip!) + "</div>";
  else if (a.form === "followup") box = asked + '<div class="ask replied">The first mate is working on a follow-up</div>';
  else if (a.form === "resolved") box = asked + '<div class="ask replied">Resolved on canvas · the first mate will close this</div>';
  else {
    box = a.bluf ? '<div class="ask"><b>' + a.text + "</b></div>" : '<div class="ask"><b>Your call:</b> ' + a.text + "</div>";
    if (a.options) box += fdOpts(key, a.options, task, a.id, a.name, undefined, "", '<span class="hint">or comment on the card</span>', X, a.rt);
  }
  box += fdAway(a.away) + fdTrail(a.trail);
  if (a.ctx)
    box += fdFold("actx" + (a.ctx.note ? " note" : ""), "x-" + task + "-" + a.id, a.ctx.note ? "First mate adds" : "Context", "ctx:" + a.id, a.ctx.open, X);
  return '<div class="askbox" id="a-' + fdEsc(task) + "-" + fdEsc(a.id) + '">' + box + "</div>";
}
function fdRaw(task: string, r: RawAsk, X: DrawState): string {
  const key = "ask-" + task + "-c-" + r.id;
  const q = '<div class="ask"><b>Your call:</b> ' + r.text + (r.blocking ? ' <span class="fl">blocking</span>' : "") + "</div>";
  let body: string;
  if (r.noButtons)
    body =
      q +
      '<div class="m">No buttons here: ' +
      fdEsc(r.noButtons) +
      '. <a href="' +
      fdEsc(r.url) +
      '"' +
      NEW_TAB +
      ">Answer it on the canvas ↗</a>, or comment on this card.</div>";
  else
    body =
      q +
      fdOpts(
        key,
        r.options,
        task,
        "c-" + r.id,
        r.name,
        r.picked,
        r.picked !== undefined ? "You picked <b>" + fdEsc(fdCut(r.picked, 100)) + "</b> · the first mate is delivering it" : "",
        r.picked === undefined ? '<span class="hint">or comment on the card</span>' : "",
        X,
        r.rt,
      );
  return (
    '<div class="askbox raw" id="a-' +
    fdEsc(task) +
    "-c-" +
    fdEsc(r.id) +
    '"><div class="ask-tag">' +
    fdEsc(r.tag) +
    "</div>" +
    body +
    fdAway(r.away) +
    fdTrail(r.trail) +
    "</div>"
  );
}
function fdLinks(list: Link[]): string {
  return list.map((l) => '<a href="#t-' + fdEsc(l.id) + '">' + fdEsc(l.title) + "</a>").join(", ");
}
// everything of a card below its title, strip and trail
export function fdInside(c: Card, X: DrawState): string {
  let h = fdAgent(c.agent, c.id, X) + fdCanvas(c.canvas, X);
  if (c.final) h += fdFold("cnotes cv-d", "cvf-" + c.id, fdEsc(c.final), "final", true, X, X.focus);
  (c.asks || []).forEach((a) => {
    h += fdAsk(c.id, a, X);
  });
  if (c.answered && X.body) h += X.body.slots.answered || "";
  (c.raw || []).forEach((r) => {
    h += fdRaw(c.id, r, X);
  });
  if (c.links)
    h +=
      '<div class="cv-links"><a class="cv-open" href="' +
      fdEsc(c.links.canvas) +
      '"' +
      NEW_TAB +
      ">Open canvas ↗</a>" +
      fdPaseo(c.links.paseo, c.links.app) +
      "</div>";
  h += fdAgent(c.endAgent, c.id, X);
  if (c.blockedOn !== undefined) h += '<div class="bo"><b>Blocked on:</b> ' + fdEsc(c.blockedOn) + "</div>";
  if (c.text) h += '<div class="nt">' + c.text + "</div>";
  if (c.cardFold) h += fdFold("cnotes", "cd-" + c.id, "Card", "card", false, X);
  if (c.notes) h += fdFold("cnotes", "fn-" + c.id, "Notes", "notes", false, X);
  h += fdCm(c.cm);
  if (c.after || c.then)
    h += '<div class="dp">' + [c.after ? "after " + fdLinks(c.after) : "", c.then ? "then " + fdLinks(c.then) : ""].filter(Boolean).join(" · ") + "</div>";
  return h;
}
export function fdCardHtml(c: Card, X: DrawState): string {
  const name = fdEsc(c.title);
  const title = c.url ? '<a href="' + fdEsc(c.url) + '"' + NEW_TAB + ">" + name + "</a>" : name;
  const id = "t-" + c.id;
  const head =
    '<article class="task s-' +
    c.group +
    (c.failed ? " s-failed" : "") +
    '" id="' +
    fdEsc(id) +
    '"' +
    (c.read ? ' data-h="' + c.read + '"' : "") +
    '><div class="tt"><span class="ttl">' +
    title +
    "</span>" +
    (c.host ? '<span class="chip c-host">on ' + fdEsc(c.host) + "</span>" : "") +
    (c.failed ? '<span class="chip c-fail">failed</span>' : "") +
    (c.read ? '<button class="mr" type="button">Mark read</button>' : "") +
    "</div>" +
    fdRecap(c.recap) +
    fdTrail(c.trail);
  if (!c.lite) return head + fdInside(c, X) + "</article>";
  const z = "lz-" + c.id;
  const open = X.held && (X.focus || !!X.S[z]);
  const inner = !X.held ? "" : X.body ? X.body.slots.main || "" : WAIT;
  return (
    head +
    '<details class="lz" id="' +
    fdEsc(z) +
    '"' +
    (open ? " open" : "") +
    '><summary>Show card</summary><div class="lzb">' +
    inner +
    "</div></details></article>"
  );
}
// ---- the list: what is in each group, with the finished cards split by what this browser has read
export type ListGroup = { id: string; tag: "section" | "details"; rows: boolean; hidden: boolean; ids: string[]; head: string; unread?: number; read?: number };
const fdUnread = (c: Card, R: Record<string, string>): boolean => !!c.read && R["t-" + c.id] !== c.read;
export function fdGroups(M: Pick<Model, "groups" | "cards">, R: Record<string, string>): ListGroup[] {
  const out: ListGroup[] = [];
  M.groups.forEach((g) => {
    const cards = g.ids.map((i) => M.cards[i]).filter(Boolean);
    if (!cards.length) return;
    if (g.k === "done" && cards.some((c) => c.read && !c.failed)) {
      const u = cards.filter((c) => fdUnread(c, R));
      const d = cards.filter((c) => !fdUnread(c, R));
      const n = (l: Card[]) => l.filter((c) => !c.failed).length;
      out.push({
        id: "g-doneu",
        tag: "section",
        rows: true,
        hidden: !u.length,
        ids: u.map((c) => c.id),
        head:
          '<h3>Done, unread <span class="n">(<span class="cn">' + u.length + '</span>)</span> <button class="mra" type="button">Mark all read</button></h3>',
        unread: n(u),
        read: n(d),
      });
      out.push({
        id: "g-done",
        tag: "details",
        rows: true,
        hidden: !d.length,
        ids: d.map((c) => c.id),
        head: '<summary><h3>Done <span class="n">(<span class="cn">' + d.length + "</span>)</span></h3></summary>",
      });
      return;
    }
    const h = "<h3>" + fdEsc(g.label) + ' <span class="n">(' + cards.length + ")</span></h3>";
    const fold = g.k === "done" || g.k === "parked";
    out.push({
      id: "g-" + g.k,
      tag: fold ? "details" : "section",
      rows: false,
      hidden: false,
      ids: cards.map((c) => c.id),
      head: fold ? "<summary>" + h + "</summary>" : h,
    });
  });
  return out;
}
export function fdSummary(M: Pick<Model, "globals" | "groups" | "cards">, R: Record<string, string>): string {
  let s = "";
  let failed = 0;
  const groups = fdGroups(M, R);
  M.groups.forEach((g) => {
    if (g.k === "done")
      g.ids.forEach((i) => {
        if (M.cards[i] && M.cards[i].failed) failed++;
      });
  });
  M.groups.forEach((g) => {
    const n = g.ids.length - (g.k === "done" ? failed : 0);
    if (!n) return;
    if (g.k === "done" && groups.some((x) => x.id === "g-doneu")) {
      const u = groups.filter((x) => x.id === "g-doneu")[0];
      s +=
        '<a href="#g-doneu" class="sum c-done" data-k="u"' +
        (u.unread ? "" : " hidden") +
        ">" +
        u.unread +
        ' done, unread</a><a href="#g-done" class="sum c-done" data-k="d"' +
        (u.read ? "" : " hidden") +
        ">" +
        u.read +
        " done</a>";
      return;
    }
    s += '<a href="#g-' + g.k + '" class="sum c-' + g.k + '">' + n + " " + (g.k === "you" ? "needs you" : fdEsc(g.label.toLowerCase())) + "</a>";
  });
  if (failed) s += '<a href="#g-done" class="sum c-fail">' + failed + " failed</a>";
  const b = M.globals.busy;
  if (b) s += '<span class="sum c-running">' + b + " agent" + (b > 1 ? "s" : "") + " working</span>";
  if (M.globals.canvasDown) s += DOWN;
  return (
    '<div class="summary">' + s + '<span class="m">live: the deck pushes each change as it happens (last change <span data-chg="time"></span>)</span></div>'
  );
}
export const EMPTY = '<div class="m">No tasks for this project yet.</div>';
// the whole list as text (tests read it; the page builds the same shape element by element)
export function fdListHtml(
  M: Pick<Model, "globals" | "groups" | "cards">,
  ui: { S?: Record<string, unknown>; R?: UiState["r"]; card(id: string): DrawState },
): string {
  const g = fdGroups(M, ui.R || {});
  return (
    fdSummary(M, ui.R || {}) +
    "\n" +
    g
      .map((x) => {
        const cards = x.ids.map((i) => fdCardHtml(M.cards[i], ui.card(i))).join("\n");
        return (
          "<" +
          x.tag +
          ' class="grp" id="' +
          x.id +
          '"' +
          (x.hidden ? " hidden" : "") +
          (x.tag === "details" && ui.S && ui.S[x.id] ? " open" : "") +
          ">" +
          x.head +
          "\n" +
          (x.rows ? '<div class="rows">' + cards + "</div>" : cards) +
          "</" +
          x.tag +
          ">"
        );
      })
      .join("\n") +
    (g.length ? "" : "\n" + EMPTY)
  );
}
export function fdNavHtml(M: Pick<Model, "groups" | "cards">): string {
  return M.groups
    .filter((g) => g.ids.length)
    .map((g) => {
      const items = g.ids.map((i) => M.cards[i]).filter(Boolean);
      const cap = items.length > 7;
      const lis = items
        .map((c) => {
          const n = fdEsc(c.title);
          return (
            "<li" +
            (c.failed ? ' class="fail"' : "") +
            '><a class="tn-a" href="#t-' +
            fdEsc(c.id) +
            '" data-t="t-' +
            fdEsc(c.id) +
            '" title="' +
            n +
            '">' +
            n +
            "</a></li>"
          );
        })
        .join("");
      const more = cap
        ? '<button class="tn-more" type="button" aria-expanded="false" data-more="' +
          (items.length - 5) +
          ' more">' +
          MORE +
          "<span>" +
          (items.length - 5) +
          " more</span></button>"
        : "";
      return (
        '<div class="tn-st t-' +
        g.k +
        '" data-k="' +
        g.k +
        '" data-n="' +
        items.length +
        '" data-label="' +
        fdEsc(g.label) +
        '"' +
        (cap ? " data-cap" : "") +
        '><button class="tn-h" type="button" aria-expanded="true">' +
        ICONS[g.k as GroupKey] +
        '<span class="tn-l">' +
        fdEsc(g.label) +
        '</span><span class="tn-c">' +
        items.length +
        "</span>" +
        ICONS.down +
        "</button><ul>" +
        lis +
        "</ul>" +
        more +
        "</div>"
      );
    })
    .join("");
}
// ---- the tab's copy of the deck's data
export function fdModel(): Model {
  return { epoch: "", seq: 0, at: "", globals: null as unknown as Globals, groups: [], cards: {}, css: "" };
}
// Applies a snapshot or a delta. Returns what moved ({cards:[ids],gone:[ids]}), or null when the message does not start
// where this copy is (a change was missed): the caller then asks for a snapshot.
export function fdApply(M: Model, m: SnapMsg | DeltaMsg): { cards: string[]; gone: string[] } | null {
  if (m.t === "snap") {
    const gone = Object.keys(M.cards).filter((i) => !m.cards[i]);
    M.epoch = m.epoch;
    M.seq = m.seq;
    M.at = m.at;
    M.globals = m.globals;
    M.groups = m.groups;
    M.cards = m.cards;
    M.css = m.css;
    return { cards: Object.keys(m.cards), gone };
  }
  if (m.epoch !== M.epoch || m.from !== M.seq) return null;
  M.seq = m.seq;
  M.at = m.at;
  if (m.globals) M.globals = m.globals;
  if (m.groups) M.groups = m.groups;
  if (m.css !== undefined) M.css = m.css;
  const ch = Object.keys(m.cards || {});
  ch.forEach((i) => {
    M.cards[i] = m.cards![i];
  });
  (m.gone || []).forEach((i) => {
    delete M.cards[i];
  });
  return { cards: ch, gone: m.gone || [] };
}
// the recent list with this task first, at most RECENT long; .out are the tasks that fell off it
export function fdTouch(list: string[], id: string): { list: string[]; out: string[] } {
  const next = [id].concat(list.filter((x) => x !== id));
  return { list: next.slice(0, RECENT), out: next.slice(RECENT) };
}
