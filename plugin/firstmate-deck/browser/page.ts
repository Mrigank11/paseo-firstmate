// The page's inline script. The page file is a frame with an empty list: the deck's web server pushes the data over a
// websocket (feed-server.ts) and this script is the only writer of the task list, drawing it with shared/card.ts from that
// data and from what this browser owns (open folds, read marks, picked options, focus, the six tasks it holds). Each
// change patches just the cards that moved (Idiomorph), so everything else stays: scroll, selection, frames.
// A tab holds the insides (canvases, notes) of the six tasks last opened or focused; free places go to the tasks that
// need the captain. Everything else is its header until opened.
// Lavish's iframe has an opaque origin: localStorage may throw, so state lives in memory, mirrored to localStorage when
// allowed, else to window.name, and shared between browsers over the same socket (marks.ts).
// A lost socket says "Reconnecting" over the list as it stands and comes back with the number of the last change it has,
// so it is sent only what it missed.
// Bundled by scripts/build-assets.mjs into generated/assets.ts PAGE_JS; the project and the feed address arrive in FD_PAGE_CFG
// (browser/globals.d.ts), written ahead of it by server/page-script.ts.
import { Idiomorph } from "idiomorph";
import { anchorIds } from "../shared/anchors.ts";
import { fdApply, fdCardHtml, fdEsc, fdGroups, fdModel, fdNavHtml, fdSummary, fdTouch, EMPTY as FD_EMPTY } from "../shared/card.ts";
import { RECENT as FD_RECENT } from "../shared/card-types.ts";

(function () {
  var PR = FD_PAGE_CFG.project,
    K = "fd:" + PR + ":state",
    P = K + "|",
    FEED = FD_PAGE_CFG.feed,
    ls = null,
    S: any = {};
  try {
    localStorage.setItem(K + "t", "1");
    localStorage.removeItem(K + "t");
    ls = localStorage;
  } catch {}
  try {
    var raw = (ls && ls.getItem(K)) || (window.name.indexOf(P) === 0 ? window.name.slice(P.length) : "");
    if (raw) S = JSON.parse(raw) || {};
  } catch {}
  function save() {
    var s = JSON.stringify(S);
    try {
      if (ls) ls.setItem(K, s);
    } catch {}
    try {
      if (!window.name || window.name.indexOf(P) === 0) window.name = P + s;
    } catch {}
  }
  var R = S._r && typeof S._r === "object" ? S._r : {};
  S._r = R;
  if (!Array.isArray(S._lru)) S._lru = [];
  var d = document;
  function $(i) {
    return d.getElementById(i);
  }
  function live() {
    return $("live");
  }
  function q(root, sel) {
    return [].slice.call(root.querySelectorAll(sel));
  }
  // the data, the cards on screen (their element and the text they were drawn from), the insides this tab holds
  var M = fdModel(),
    els = {},
    BODY = {},
    CSSK = {},
    Q = {},
    held = [],
    F = null,
    shown = false;
  // ---- small per-page preferences other scripts keep in this state (the task navigator's fold): saved like the rest, synced
  window.__fdPref = function (k, v) {
    if (arguments.length < 2) return S[k];
    S[k] = v;
    save();
    push();
  };
  window.__fdPrefKeys = function (p) {
    return Object.keys(S).filter(function (k) {
      return k.indexOf(p) === 0 && S[k] === 1;
    });
  };
  // put the stored choices on folds. On the whole document this leaves the cards alone: how a card's folds stand depends on
  // whether the tab holds that task, which drawing it already decides (card-script.ts)
  function restore(root) {
    q(root, "details[id]").forEach(function (x) {
      if (x.id in S && !(root === d && x.closest("#live article.task"))) x.open = !!S[x.id];
    });
  }
  // ---- the six tasks this tab holds: the last opened or focused, then those that need the captain
  function wanted() {
    var l = S._lru.filter(function (i) {
      return (!M.seq || !!M.cards[i]) && i !== F;
    });
    if (F) l.unshift(F);
    M.groups.forEach(function (g) {
      if (g.k === "you")
        g.ids.forEach(function (i) {
          if (l.indexOf(i) < 0) l.push(i);
        });
    });
    return l.slice(0, FD_RECENT);
  }
  function have() {
    var h = {};
    held.forEach(function (i) {
      if (BODY[i]) h[i] = BODY[i].hash;
    });
    return h;
  }
  // brings `held` up to date; returns the tasks that came or went (their cards draw differently now)
  function hold() {
    var next = wanted();
    if (next.join("\n") === held.join("\n")) return [];
    var moved = next.filter(function (i) {
        return held.indexOf(i) < 0;
      }),
      out = held.filter(function (i) {
        return next.indexOf(i) < 0;
      });
    out.forEach(function (i) {
      delete BODY[i];
    });
    held = next;
    send({ t: "want", want: held, have: have() });
    return moved.concat(out);
  }
  function recent(id) {
    S._lru = fdTouch(S._lru, id).list;
    save();
  }
  function touch(id) {
    recent(id);
    render([id]);
  }
  function focused() {
    if (S["tn-focus"] !== 1) return null;
    var k = window.__fdPrefKeys("tn-sel:")[0],
      id = k ? k.slice(9) : null;
    return id && M.cards[id] ? id : null;
  }
  // ---- drawing
  function look(id) {
    var h = held.indexOf(id) >= 0;
    return { S: S, R: R, Q: Q, held: h, body: h ? BODY[id] || null : null, focus: id === F };
  }
  function parse(html) {
    var w = d.createElement("div");
    w.innerHTML = html;
    anchorIds(w);
    clocks(w);
    return w;
  }
  var MORPH = {
    morphStyle: "innerHTML" as const,
    restoreFocus: true,
    callbacks: {
      beforeNodeMorphed: function (n, m) {
        if (n.nodeName === "IFRAME" && m.nodeName === "IFRAME" && n.getAttribute("srcdoc") === m.getAttribute("srcdoc")) return false;
        return true; // idiomorph only cancels on `false`
      },
    },
  };
  // make `node` look like `fresh`, touching only what differs
  function patch(node, fresh) {
    [].slice.call(node.attributes).forEach(function (a) {
      if (!fresh.hasAttribute(a.name)) node.removeAttribute(a.name);
    });
    [].slice.call(fresh.attributes).forEach(function (a) {
      if (node.getAttribute(a.name) !== a.value) node.setAttribute(a.name, a.value);
    });
    // oxlint-disable-next-line typescript/no-floating-promises -- without the async option the morph runs synchronously
    Idiomorph.morph(node, [].slice.call(fresh.childNodes), MORPH);
  }
  function draw(id) {
    var c = M.cards[id];
    if (!c) {
      delete els[id];
      return;
    }
    var html = fdCardHtml(c, look(id)),
      had = els[id];
    if (had && had.html === html) return;
    var w = parse(html);
    // a finished card's inside arrives as one piece, drawn without this browser's folds: put them on it
    if (held.indexOf(id) >= 0)
      q(w, ".lzb").forEach(function (z) {
        restore(z);
        if (id === F)
          q(z, "details.cv-d").forEach(function (x) {
            x.open = true;
          });
      });
    var fresh = w.firstElementChild;
    if (!had) els[id] = { node: fresh, html: html };
    else {
      patch(had.node, fresh);
      had.html = html;
      clocks(had.node);
    }
  }
  // put `nodes` into `box` in this order, moving as little as possible; what does not belong is removed by sweep()
  function place(box, nodes) {
    var ref = box.firstElementChild;
    nodes.forEach(function (n) {
      while (ref && nodes.indexOf(ref) < 0) ref = ref.nextElementSibling;
      if (n === ref) {
        ref = ref.nextElementSibling;
        return;
      }
      if (box.moveBefore && n.isConnected && box.isConnected) box.moveBefore(n, ref);
      else box.insertBefore(n, ref);
    });
  }
  function sweep(box, nodes) {
    [].slice.call(box.children).forEach(function (n) {
      if (nodes.indexOf(n) < 0) box.removeChild(n);
    });
  }
  var parts = {};
  // one block of the list that is not a card (the summary line, a group's heading): kept while its text is the same
  function block(key, html) {
    var p = parts[key];
    if (p && p.html === html) return p.node;
    var fresh = parse(html).firstElementChild;
    if (!p || p.node.tagName !== fresh.tagName) p = parts[key] = { node: fresh, html: html };
    else {
      patch(p.node, fresh);
      p.html = html;
      clocks(p.node);
    }
    return p.node;
  }
  function list() {
    var el = live();
    if (!el || !M.seq) return;
    var top = [block("summary", fdSummary(M, R))],
      todo = [];
    fdGroups(M, R).forEach(function (g) {
      var key = "g:" + g.id,
        x = parts[key];
      if (!x || x.node.tagName.toLowerCase() !== g.tag || !!x.rows !== g.rows) {
        var n = d.createElement(g.tag);
        n.className = "grp";
        n.id = g.id;
        x = parts[key] = { node: n, rows: null, open: false };
        if (g.rows) {
          x.rows = d.createElement("div");
          x.rows.className = "rows";
        }
      }
      var box = x.node,
        head = block("h:" + g.id, g.head),
        cards = g.ids.map(function (i) {
          if (!els[i]) draw(i);
          return els[i].node;
        });
      if (box.hidden !== g.hidden) box.hidden = g.hidden;
      if (g.tag === "details" && x.open !== !!S[g.id]) box.open = x.open = !!S[g.id];
      if (x.rows) {
        todo.push([box, [head, x.rows]], [x.rows, cards]);
      } else todo.push([box, [head].concat(cards)]);
      top.push(box);
    });
    if (top.length === 1) top.push(block("empty", FD_EMPTY));
    todo.unshift([el, top]);
    todo.forEach(function (t) {
      place(t[0], t[1]);
    });
    todo.forEach(function (t) {
      sweep(t[0], t[1]);
    });
  }
  // ---- what sits around the list: comment trails of the page and its sections, the session banner
  function fill() {
    var g = M.globals;
    if (!g) return;
    q(d, "[data-trail-slot]").forEach(function (s) {
      var h = g.trails[s.getAttribute("data-trail-slot")] || "";
      if (s.__h !== h) {
        s.__h = h;
        s.innerHTML = h;
        clocks(s);
      }
    });
    var b = g.banner,
      h = b ? '<div class="banner ' + (b.kind === "ended" ? "b-off" : "b-bad") + '" role="status">' + fdEsc(b.text) + "</div>" : "";
    q(d, '[data-slot="banner"]').forEach(function (s) {
      if (s.__h !== h) {
        s.__h = h;
        s.innerHTML = h;
      }
    });
  }
  // the task navigator (nav-script.ts) builds from the same data and re-reads the unread marks
  function tn() {
    if (window.__tn && M.seq)
      try {
        window.__tn(fdNavHtml(M));
      } catch {}
  }
  // Keyboard focus survives an update: remember the focused element's id (or its <details> id, for a summary) and put it back.
  function fkey() {
    var a = d.activeElement,
      el = live();
    if (!a || !el || !el.contains || !el.contains(a)) return null;
    if (a.id) return a.id;
    var p = a.parentElement;
    return a.tagName === "SUMMARY" && p && p.id ? "sum:" + p.id : null;
  }
  function refocus(k) {
    if (!k || (d.activeElement && d.activeElement !== d.body)) return;
    var t = null;
    if (k.indexOf("sum:") === 0) {
      var x = $(k.slice(4));
      t = x && x.querySelector("summary");
    } else t = $(k);
    if (t && t.focus)
      try {
        t.focus({ preventScroll: true });
      } catch {}
  }
  // the one update step: draw the cards that moved (all of them when `ids` is null), then arrange and refresh around them
  function render(ids) {
    if (!M.seq) {
      hold();
      return;
    }
    var fk = fkey(),
      was = F;
    F = focused();
    if (F && F !== was && S._lru[0] !== F) recent(F);
    var todo = (ids === null ? Object.keys(M.cards) : ids).concat(hold());
    if (F !== was) todo.push(was, F);
    todo.forEach(function (i, n) {
      if (i && todo.indexOf(i) === n) draw(i);
    });
    list();
    fill();
    refocus(fk);
    tn();
    attn();
  }
  function css(t) {
    var st = $("fd-cv-css");
    if (!st) {
      if (!t) return;
      st = d.createElement("style");
      st.id = "fd-cv-css";
      d.head.appendChild(st);
    }
    if (st.textContent !== t) st.textContent = t;
  }
  function bodyCss(t) {
    if (!t || CSSK[t]) return;
    CSSK[t] = 1;
    var st = d.createElement("style");
    st.setAttribute("data-cv-snap", "");
    st.textContent = t;
    d.head.appendChild(st);
  }
  // ---- read marks: a done card is read when R["t-<task>"] equals the card's hash (data-h); editing the card makes it unread again
  d.addEventListener("click", function (e) {
    var b = (e.target as Element).closest && (e.target as Element).closest("button.mr,button.mra");
    if (!b) return;
    var cards = b.classList.contains("mr") ? [b.closest(".task")] : q(d, "#g-doneu .task");
    cards.forEach(function (t) {
      var h = t && t.getAttribute("data-h");
      if (h) R[t.id] = h;
    });
    save();
    render([]);
    push();
  });
  // ---- folds. Only the captain's own opening and shutting is a choice (a click; Enter and Space click too): what a redraw
  // opens or shuts is the page's default and is not stored. A click on a fold of a task not held takes the task in (its
  // inside follows); on a held one it also counts as recent.
  d.addEventListener("click", function (e) {
    var s = (e.target as Element).closest && (e.target as Element).closest("summary");
    if (!s || e.defaultPrevented || (e.target as Element).closest("a,button")) return;
    var x = s.parentElement,
      c = x && x.closest && x.closest("#live article.task"),
      id = c && c.id.slice(2);
    if (id && held.indexOf(id) < 0) {
      e.preventDefault();
      if (x.id) S[x.id] = 1;
      touch(id);
      return;
    }
    if (x.id) {
      S[x.id] = (x as HTMLDetailsElement).open ? 0 : 1;
      save();
    }
    if (id && S._lru[0] !== id)
      setTimeout(function () {
        touch(id);
      }, 0);
  });
  function reveal(id) {
    var t = id && $(id);
    if (!t) return;
    var c = t.closest && t.closest("#live article.task");
    if (c) {
      var tid = c.id.slice(2);
      if (c === t && c.querySelector(":scope > details.lz")) S["lz-" + tid] = 1;
      if (S._lru[0] !== tid || c === t) touch(tid);
      t = $(id);
    }
    for (var p: any = t && t.parentElement; p; p = p.parentElement)
      if (p.tagName === "DETAILS" && !p.open) {
        p.open = true;
        if (p.id) S[p.id] = 1;
      }
    save();
  }
  window.__fdOpen = function (id) {
    reveal(id);
  };
  // the navigator changed the focus view or its selection
  window.__fdFocus = function () {
    render([]);
  };
  d.addEventListener("click", function (e) {
    var a = (e.target as Element).closest && (e.target as Element).closest('a[href^="#"]');
    if (a) reveal(a.getAttribute("href").slice(1));
  });
  // ---- the browser tab and the "new" dots. The data carries the Needs-you count and one attention key per task; the
  // shared marks carry the keys the captain last saw. Unseen = keys that differ from the seen ones (nothing is unseen
  // until something has been stored). Looking at the page for 3 s while its tab is visible marks what it showed as seen,
  // and that is shared. The tab itself is set through Lavish's window.lavish.setDocumentMeta when the Lavish serving
  // this page has it (stock Lavish does not: then only the dots work).
  var A = null,
    SEEN = null,
    SA = "",
    SV = null,
    metaSig = null,
    staleNow = false;
  function unseen() {
    var u = [];
    if (!A || !SEEN) return u;
    Object.keys(A.keys).forEach(function (k) {
      if (SEEN[k] !== A.keys[k]) u.push(k);
    });
    return u;
  }
  function dots(u) {
    var st = $("fd-new");
    if (!st) {
      st = d.createElement("style");
      st.id = "fd-new";
      d.head.appendChild(st);
    }
    var rules = u
      .filter(function (k) {
        return /^t-[\w.-]+$/.test(k);
      })
      .map(function (k) {
        return (
          '[id="' +
          k +
          '"] .ttl::after{content:"new";margin-left:8px;padding:1px 6px;border-radius:9px;background:#2563eb;color:#fff;font:600 10px/14px system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase;vertical-align:2px}' +
          '.tn-a[data-t="' +
          k +
          '"]::after{content:"";position:absolute;right:7px;top:50%;width:7px;height:7px;margin-top:-3.5px;border-radius:50%;background:#2563eb}'
        );
      })
      .join("");
    if (st.textContent !== rules) st.textContent = rules;
  }
  function icon(n, newer) {
    var bad = staleNow,
      s =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="' +
        (bad ? "#9ca3af" : "#1c1b19") +
        '"/>' +
        '<text x="16" y="23" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="20" fill="#fff">F</text>';
    if (!bad && n > 0)
      s +=
        '<circle cx="22" cy="22" r="10" fill="#d97706"/><text x="22" y="26.5" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="13" fill="#fff">' +
        (n > 9 ? "9+" : n) +
        "</text>";
    if (!bad && newer) s += '<circle cx="25" cy="7" r="6" fill="#2563eb" stroke="#fff" stroke-width="2"/>';
    return "data:image/svg+xml," + encodeURIComponent(s + "</svg>");
  }
  function meta() {
    if (!A) return;
    var u = unseen(),
      lv = window.lavish;
    if (!lv || !lv.setDocumentMeta) return;
    var t = staleNow ? "\u26a0 " + A.title : (A.n > 0 ? "(" + A.n + ") " : "") + (u.length ? "* " : "") + A.title,
      sig = t + "|" + (staleNow ? "s" : A.n + "/" + (u.length ? 1 : 0));
    if (sig === metaSig) return;
    try {
      lv.setDocumentMeta({ title: t, icon: icon(A.n, u.length > 0) });
      metaSig = sig;
    } catch {}
  }
  function seeSoon(u) {
    if (SV && (!u.length || d.visibilityState !== "visible")) {
      clearTimeout(SV);
      SV = null;
    }
    if (SV || !u.length || d.visibilityState !== "visible") return;
    var shown = JSON.parse(JSON.stringify(A.keys));
    SV = setTimeout(function () {
      SV = null;
      if (d.visibilityState !== "visible") return;
      var at = new Date().toISOString();
      if (at <= SA) at = new Date(Date.parse(SA) + 1).toISOString();
      SA = at;
      SEEN = shown;
      send({ t: "marks", s: { at: at, keys: shown } });
      attn();
    }, 3000);
  }
  function attn() {
    var g = M.globals;
    if (!g) return;
    var keys: any = {};
    Object.keys(M.cards).forEach(function (i) {
      if (M.cards[i].attn) keys["t-" + i] = M.cards[i].attn;
    });
    if (g.attention.page) keys.page = g.attention.page;
    A = { n: g.attention.n, title: g.attention.title, keys: keys };
    var u = unseen();
    dots(u);
    meta();
    seeSoon(u);
  }
  d.addEventListener("visibilitychange", function () {
    attn();
    if (d.visibilityState === "visible" && !ws) connect();
  });
  // ---- direct lane: holding Shift swaps the route tags on the option rows to the other side (CSS on html.fd-shift), seen on a
  // key press while the page has focus and on every mouse move (which carries the Shift state without focus). A click or Enter
  // with Shift held sends the pick the other way: the click's own shiftKey goes with it, and the deck decides.
  var shiftOn = false;
  function shifted(on) {
    on = !!on;
    if (on === shiftOn) return;
    shiftOn = on;
    d.documentElement.classList.toggle("fd-shift", on);
  }
  d.addEventListener("keydown", function (e) {
    if (e.key === "Shift") shifted(true);
  });
  d.addEventListener("keyup", function (e) {
    if (e.key === "Shift") shifted(false);
  });
  d.addEventListener(
    "mousemove",
    function (e) {
      shifted(e.shiftKey);
    },
    { passive: true },
  );
  d.addEventListener(
    "mouseover",
    function (e) {
      shifted(e.shiftKey);
    },
    { passive: true },
  );
  window.addEventListener("blur", function () {
    shifted(false);
  });
  // ---- answering a question: the pick shows as sending until the deck's data says it arrived
  d.addEventListener("click", function (e) {
    var b = (e.target as Element).closest && (e.target as Element).closest("button.opt");
    if (b) choose(b, e.shiftKey);
  });
  // Enter with Shift held on a focused option flips it too (a browser does not always carry Shift on the click it makes from a key)
  d.addEventListener("keydown", function (e) {
    if (!e.shiftKey || e.key !== "Enter") return;
    var b = (e.target as Element).closest && (e.target as Element).closest("button.opt");
    if (!b) return;
    e.preventDefault();
    choose(b, true);
  });
  function choose(b, shift) {
    if (b.disabled || b.classList.contains("on")) return;
    var box = b.closest(".opts"),
      card = b.closest("article") || b,
      lv = window.lavish,
      task = b.getAttribute("data-task"),
      k = box.getAttribute("data-key");
    function say(t) {
      var l = card.querySelector('.opts[data-key="' + k + '"] .pickline');
      if (l) {
        l.hidden = false;
        l.textContent = t;
      }
    }
    if (!lv || !lv.queuePrompt) {
      say("open this page in Lavish to answer");
      return;
    }
    var opt = b.getAttribute("data-opt"),
      title = b.getAttribute("data-title"),
      ask = b.getAttribute("data-ask");
    Q[k] = { opt: opt, task: task, at: Date.now() };
    recent(task);
    render([task]);
    card = (els[task] || {}).node || card;
    try {
      lv.queuePrompt("Picked: " + opt, {
        tag: "choice",
        text: title + ": " + opt,
        element: card,
        queueKey: k,
        data: shift ? { kind: "ask-choice", task: task, ask: ask, option: opt, shift: true } : { kind: "ask-choice", task: task, ask: ask, option: opt },
      });
      if (lv.sendQueuedPrompts) lv.sendQueuedPrompts();
    } catch {
      delete Q[k];
      render([task]);
      say("could not send, comment on the card instead");
    }
  }
  function expire() {
    var now = Date.now(),
      old = [];
    Object.keys(Q).forEach(function (k) {
      if (now - Q[k].at > 120000) {
        old.push(Q[k].task);
        delete Q[k];
      }
    });
    if (old.length) render(old);
  }
  // ---- clocks. The data never changes as time passes (that would send it again every minute): it carries only timestamps,
  // and the browser writes the words. data-so = when a running agent started ("N min so far"), data-ago = since when a flag
  // has held ("silent N min"), data-chg = the time of the last change (the "last update" stamp); data-late = how long a
  // comment may sit as "sending" on this screen before it shows as late (this browser's clock only, never compared with the daemon's).
  function dur(sec) {
    var m = Math.floor(sec / 60);
    return m < 60 ? m + " min" : m < 1440 ? Math.floor(m / 60) + " h " + (m % 60 < 10 ? "0" : "") + (m % 60) + " min" : Math.floor(m / 1440) + " d";
  }
  var CHG = 0;
  function p2(n) {
    return n < 10 ? "0" + n : "" + n;
  }
  function chgText(kind) {
    if (!CHG) return "";
    var t = new Date(CHG);
    if (kind === "time") return p2(t.getHours()) + ":" + p2(t.getMinutes()) + ":" + p2(t.getSeconds());
    try {
      var o: any = {};
      new Intl.DateTimeFormat("en-GB", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZoneName: "short",
      })
        .formatToParts(t)
        .forEach(function (x) {
          o[x.type] = x.value;
        });
      return o.year + "-" + o.month + "-" + o.day + " " + o.hour + ":" + o.minute + " " + o.timeZoneName;
    } catch {
      return t.toISOString();
    }
  }
  function clocks(root?) {
    root = root || d;
    var now = Date.now();
    q(root, "[data-chg]").forEach(function (e) {
      var t = chgText(e.getAttribute("data-chg"));
      if (t && e.textContent !== t) e.textContent = t;
    });
    q(root, "[data-so]").forEach(function (e) {
      var t = dur(Math.max(0, (now - Number(e.getAttribute("data-so"))) / 1000)) + " so far";
      if (e.textContent !== t) e.textContent = t;
    });
    q(root, "[data-ago]").forEach(function (e) {
      var t = dur(Math.max(0, (now - Number(e.getAttribute("data-ago"))) / 1000));
      if (e.textContent !== t) e.textContent = t;
    });
    q(root, ".st-send[data-late]").forEach(function (e) {
      var o = e.__t || (e.__t = now);
      if (now - o > Number(e.getAttribute("data-late"))) e.classList.add("st-late");
    });
  }
  setInterval(function () {
    clocks();
    expire();
  }, 15000);
  // ---- what the deck sends
  function marks(ui) {
    if (!ui) return false;
    var ch = false,
      rr = ui.r || {},
      oo = ui.o || {};
    Object.keys(rr).forEach(function (k) {
      if (R[k] !== rr[k]) {
        R[k] = rr[k];
        ch = true;
      }
    });
    Object.keys(oo).forEach(function (k) {
      if (!(k in S)) {
        S[k] = oo[k];
        ch = true;
      }
    });
    if (ui.s && ui.s.at > SA) {
      SA = ui.s.at;
      SEEN = ui.s.keys || {};
      ch = true;
    }
    if (ch) save();
    return ch;
  }
  function stamp() {
    var c = Date.parse(M.at);
    if (c && c !== CHG) {
      CHG = c;
      clocks();
    }
  }
  function take(m) {
    heardAt = Date.now();
    stale();
    if (m.t === "body") {
      if (held.indexOf(m.id) < 0) return;
      BODY[m.id] = m;
      bodyCss(m.css);
      render([m.id]);
      return;
    }
    if (m.t !== "snap" && m.t !== "delta") return;
    var ch = fdApply(M, m);
    if (!ch) {
      M.epoch = "";
      M.seq = 0;
      hello();
      return;
    }
    var mine = marks(m.ui);
    stamp();
    css(M.css);
    ch.gone.forEach(function (i) {
      delete els[i];
      delete BODY[i];
    });
    render(shown ? ch.cards.concat(mine ? held : []) : null);
    if (!shown) {
      shown = true;
      restore(d);
      reveal(location.hash.slice(1));
    }
  }
  window.__fdFeed = take;
  // ---- the socket
  var ws = null,
    wait = null,
    back = 0,
    heardAt = Date.now(),
    triedAt = 0,
    ever = false,
    unsent = false;
  function conn(t) {
    var b = $("fd-conn");
    if (!b) return;
    b.hidden = !t;
    if (t && b.textContent !== t) b.textContent = t;
  }
  function send(m) {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(m));
        return true;
      } catch {}
    }
    return false;
  }
  function hello() {
    send({ t: "hello", epoch: M.epoch, seq: M.seq, want: held, have: have() });
  }
  var pt = null;
  function push() {
    unsent = true;
    clearTimeout(pt);
    pt = setTimeout(flushMarks, 400);
  }
  function flushMarks() {
    if (!unsent) return;
    var o = {};
    Object.keys(S).forEach(function (k) {
      if (k.charAt(0) !== "_") o[k] = S[k];
    });
    if (send({ t: "marks", o: o, r: R })) unsent = false;
  }
  function address() {
    var u = new URL(FEED.base),
      h = /^https?:$/.test(location.protocol) && location.hostname ? location.hostname : u.hostname;
    return "ws://" + (h.indexOf(":") >= 0 && h.charAt(0) !== "[" ? "[" + h + "]" : h) + ":" + u.port + "/" + PR + "/feed?k=" + encodeURIComponent(FEED.key);
  }
  function lost() {
    var s = ws;
    ws = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close();
      } catch {}
    }
    conn(ever ? "Reconnecting to the deck… what you see may be behind." : "Connecting to the deck…");
    clearTimeout(wait);
    wait = setTimeout(connect, Math.min(8000, 500 * Math.pow(2, back++)));
  }
  function connect() {
    clearTimeout(wait);
    if (ws) return;
    if (!FEED) {
      conn("This page gets its tasks from the deck's web server, which is switched off (read-marks port).");
      return;
    }
    if (!window.WebSocket) return;
    triedAt = Date.now();
    try {
      ws = new WebSocket(address());
    } catch {
      ws = null;
      lost();
      return;
    }
    ws.onopen = function () {
      ever = true;
      back = 0;
      triedAt = Date.now();
      conn("");
      hello();
      flushMarks();
    };
    ws.onmessage = function (e) {
      try {
        take(JSON.parse(e.data));
      } catch (err) {
        if (window.console) console.error(err);
      }
    };
    ws.onclose = ws.onerror = function () {
      lost();
    };
  }
  // Staleness is measured on THIS browser's clock only: how long ago anything arrived (the deck beats at least every
  // 20 s while its rendering runs, changed or not), so a skewed phone clock cannot raise a false alarm or hide a stall.
  function stale() {
    var b = $("fd-stale"),
      was = staleNow;
    staleNow = Date.now() - heardAt > 70000;
    if (b) b.hidden = !staleNow;
    if (was !== staleNow) meta();
  }
  // a socket that has gone silent (or never finished opening) is dead: start another
  setInterval(function () {
    stale();
    if (ws && Date.now() - Math.max(heardAt, triedAt) > 45000) lost();
  }, 5000);
  held = wanted();
  restore(d);
  connect();
})();
