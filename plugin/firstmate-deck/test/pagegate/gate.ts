// The page gate: what the captain's open tab pays and what it shows, on this checkout's deck (PG_SERVER picks another
// checkout's server directory) over an LH-sized copy, through a real Lavish 0.1.95, in ONE headless Chrome, with every
// byte counted on the wire by slowlink.ts. The checks look only at what is on screen and on the wire, so they run on any build.
//   load      a cold tab: bytes downloaded by the time the sidebar and the first card show
//   comment   a captain comment on an old done card shows on that card
//   open      a finished card opens to its inside, and keeps it through live updates
//   cache     after opening ten cards at most six hold their inside; a held card's canvas refreshes on its own change;
//             a change to a card that is not held downloads little
//   changed   one task changing for 30 s: little downloaded, and no other card's element touched
//   idle      bytes a minute with nothing changing
//   ticks     bytes a minute when only clocks tick (canvas "N s ago" lines and revision numbers)
//   busy      bytes a minute with crews working and a running card in focus view
//   correct   folds opened, a running card in focus view; crews write, cards move, comments arrive: the card and its canvas
//             stay on screen in every painted frame, and at the end the page equals a fresh load of the same data
//   recovery  the network dies over 50+ changes and returns: little downloaded, and the page equals a fresh load
//   canvas    agent-canvas fails for a while under working crews: no active card loses its canvas in any painted frame
//   restart   the plugin restarted three times: no frame reload, "Reconnecting" shown while away, never blank, updates resume
// Exit code 1 when a check in GATE_CHECKS (default all) misses its budget. Results also go to <dir>/gate-<run>.json.
// usage: PG_RUN=gate node gate.ts   env: PG_DIR, PG_SERVER, GATE_CHECKS=a,b, GATE_MIN_S=60 GATE_CORRECT_S=90 GATE_CAP_S=60
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  comment,
  DIR,
  frameWith,
  launch,
  lines,
  log,
  openCold,
  pass,
  root,
  RUN,
  setCanvas,
  setChurn,
  setLink,
  setPoke,
  sleep,
  startLink,
  startServe,
  stopAll,
  stopServe,
  wireBytes,
} from "./lib.ts";

const CHECKS = (process.env.GATE_CHECKS ?? "load,comment,open,cache,changed,idle,ticks,busy,correct,recovery,canvas,restart").split(",");
const MIN_S = +(process.env.GATE_MIN_S ?? 60),
  CORRECT_S = +(process.env.GATE_CORRECT_S ?? 90),
  CAP = +(process.env.GATE_CAP_S ?? 60) * 1000;
const BUDGET = { loadMB: 0.6, idleMB: 0.05, ticksMB: 0.05, busyMB: 0.5, changedKB: 150, otherKB: 30, recoveryMB: 0.4, held: 6 };
const result: Record<string, any> = { run: RUN, budget: BUDGET, checks: {} };
const verdict = (name: string, ok: boolean, detail: string) => {
  result.checks[name] = { ok, detail };
  log(ok ? "PASS" : "FAIL", name, detail);
};
const MB = (b: number) => (b / 1e6).toFixed(3) + " MB",
  KB = (b: number) => Math.round(b / 1000) + " KB";

let browser: any,
  page: any,
  url = "",
  docs = 0;
/** The page's frame, once the list is in it. */
const frame = async (): Promise<any> => {
  await pass(page);
  return frameWith(page, "#live article.task", CAP);
};
const until = async (ok: () => Promise<boolean>, ms: number, step = 200): Promise<boolean> => {
  for (const end = Date.now() + ms; ;) {
    if (await ok().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(step);
  }
};
const bytesOver = async (ms: number) => {
  const b = wireBytes();
  await sleep(ms);
  return wireBytes() - b;
};
/** Waits until every card the tab holds has what it asked for. */
const settled = async () => {
  const fr = await frame();
  await until(
    () => fr.evaluate(() => !document.querySelector("#live .fd-wait") && ![...document.querySelectorAll("details.lz[open] > .lzb")].some((z) => !z.firstChild)),
    15_000,
  );
};

// ---- inside the frame
const ids = (q: string) => async (): Promise<string[]> => (await frame()).evaluate((q: string) => [...document.querySelectorAll(q)].map((a) => a.id), q);
const runningWithCanvas = ids("#g-running article.task:has(.cv.has-full)");
const activeWithCanvas = ids("#live article.task:has(> .cv)");
/** The cards that carry anything inside a fold: what the tab holds beyond the list itself. */
const holding = async (): Promise<string[]> =>
  (await frame()).evaluate(() =>
    [...document.querySelectorAll("#live article.task")]
      .filter((a) =>
        [...a.querySelectorAll("details")].some((d) =>
          [...d.children].some((c) => c.tagName !== "SUMMARY" && !c.matches(".fd-wait") && c.innerHTML.length > 0),
        ),
      )
      .map((a) => a.id),
  );
/** The newest "version N" the fake crew's canvas shows on a card. */
const version = async (id: string): Promise<number> =>
  (await frame()).evaluate(
    (id: string) =>
      Math.max(0, ...[...(document.getElementById(id)?.textContent ?? "").matchAll(/(?:demo|Working on [^,]{1,80},) version (\d+)/g)].map((m) => +m[1])),
    id,
  );
/** Click a fold open the way the captain does (it may sit in a group the page keeps shut). */
const click = async (selector: string): Promise<boolean> =>
  (await frame()).evaluate((q: string) => {
    const s = document.querySelector(q) as HTMLElement | null;
    if (!s) return false;
    for (let p = s.parentElement?.parentElement; p; p = p.parentElement)
      if (p.tagName === "DETAILS" && !(p as HTMLDetailsElement).open) (p.querySelector(":scope > summary") as HTMLElement).click();
    if (!(s.parentElement as HTMLDetailsElement).open) s.click();
    return true;
  }, selector);
const focusView = async (id: string, on: boolean) =>
  (await frame()).evaluate(
    ([id, on]: [string, boolean]) => {
      if (on) (document.querySelector(`#tn-fl .tn-a[data-t="${id}"]`) as HTMLElement).click();
      if (document.body.classList.contains("tn-focus") !== on) (document.querySelector(".tn-fx") as HTMLElement).click();
    },
    [id, on] as [string, boolean],
  );

/** Watches painted frames: is each of these cards there with its canvas? And how often did the list change? */
const watch = async (cards: string[], need: "canvas" | "list", onScreen = true) =>
  (await frame()).evaluate(
    ([cards, need, onScreen]: [string[], string, boolean]) => {
      const w = window as any;
      if (w.__watch) {
        w.__watch.on = false;
        w.__watch.mo.disconnect();
      }
      const m = (w.__watch = { on: true, frames: 0, bad: 0, first: "", updates: 0, mo: null as any });
      m.mo = new MutationObserver(() => m.updates++);
      m.mo.observe(document.getElementById("live")!, { subtree: true, childList: true, characterData: true });
      const why = () => {
        if (need === "list") return document.querySelectorAll("#live article.task").length ? "" : "no cards on the page";
        for (const id of cards) {
          const c = document.getElementById(id),
            cv = c?.querySelector(".cv");
          const w = !c
            ? "card not on the page"
            : onScreen && !c.getClientRects().length
              ? "card hidden"
              : !cv
                ? "canvas gone"
                : onScreen && !cv.getClientRects().length
                  ? "canvas hidden"
                  : "";
          if (w) return `${id}: ${w}`;
        }
        return "";
      };
      const step = () => {
        if (!m.on) return;
        m.frames++;
        const x = why();
        if (x) {
          m.bad++;
          if (!m.first) m.first = `${x} (frame ${m.frames})`;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    [cards, need, onScreen] as [string[], string, boolean],
  );
const watched = async () =>
  (await frame()).evaluate(() => {
    const m = (window as any).__watch;
    m.on = false;
    m.mo.disconnect();
    return { frames: m.frames, bad: m.bad, first: m.first, updates: m.updates };
  });

/** A canonical picture of what the page shows (clock words left out). */
const snapshot = async (): Promise<Record<string, string>> =>
  (await frame()).evaluate(() => {
    const canon = (n: Node): string => {
      if (n.nodeType === 3) return (n.textContent ?? "").replace(/\s+/g, " ").trim();
      if (n.nodeType !== 1) return "";
      const e = n as Element,
        tag = e.tagName.toLowerCase();
      const attrs = [...e.attributes]
        .filter((a) => a.name !== "aria-current")
        .map((a) =>
          a.name === "class"
            ? `class="${a.value
                .split(/\s+/)
                .filter((c) => c && c !== "st-late")
                .sort()
                .join(" ")}"`
            : `${a.name}="${a.value}"`,
        )
        .sort()
        .join(" ");
      const ticking = e.matches(".ck, [data-chg]");
      return `<${tag} ${attrs}>${ticking ? "" : [...e.childNodes].map(canon).filter(Boolean).join("\n")}</${tag}>`;
    };
    const shown = (e: Element | null) => !!e && e.getClientRects().length > 0;
    const out: Record<string, string> = {
      "page mode": [...document.body.classList].sort().join(" "),
      "focus bar": shown(document.getElementById("tn-fbar")) ? (document.getElementById("tn-fbar")!.textContent ?? "") : "",
      navigator: canon(document.getElementById("tn-fl")!),
    };
    for (const a of document.querySelectorAll("#live article.task")) {
      out[`${a.id} shown`] =
        `group ${a.closest(".grp")?.id} card ${shown(a)} canvas ${shown(a.querySelector(".cv"))} full ${shown(a.querySelector(".cv-f"))} compact ${shown(a.querySelector(".cv-c"))} open ${[
          ...a.querySelectorAll("details"),
        ]
          .filter((d) => d.open)
          .map((d) => d.id)
          .join(",")}`;
      out[`${a.id} content`] = canon(a);
    }
    for (const g of document.querySelectorAll("#live .grp"))
      out[`${g.id} group`] =
        `${shown(g)} open ${(g as HTMLDetailsElement).open ?? ""} ${g.querySelector("h3")?.textContent} order ${[...g.querySelectorAll("article.task")].map((a) => a.id).join(",")}`;
    out["summary"] = canon(document.querySelector("#live .summary")!);
    document.querySelectorAll('[data-trail-slot], [data-slot="banner"]').forEach((e, i) => {
      out[`slot ${i}`] = canon(e);
    });
    out["whole list"] = canon(document.getElementById("live")!);
    return out;
  });
/** The live page against the same page loaded again with the same stored state. */
const againstFresh = async (name: string) => {
  await settled();
  const live = await snapshot();
  const d0 = docs;
  await (await frame()).evaluate(() => location.reload());
  await until(async () => docs > d0, 20_000, 100);
  await sleep(1500);
  await settled();
  await sleep(5000);
  await settled();
  const fresh = await snapshot();
  const diffs = [...new Set([...Object.keys(fresh), ...Object.keys(live)])].filter((k) => fresh[k] !== live[k]);
  const show = (k: string) => {
    const a = live[k] ?? "(missing)",
      b = fresh[k] ?? "(missing)";
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return `${k}: live …${a.slice(Math.max(0, i - 40), i + 80)}… fresh …${b.slice(Math.max(0, i - 40), i + 80)}…`.replace(/\n/g, " ");
  };
  writeFileSync(join(DIR, `${name}-${RUN}.json`), JSON.stringify({ live, fresh, diffs }, null, 1));
  return { compared: Object.keys(fresh).length, diffs: diffs.length, examples: diffs.slice(0, 4).map(show) };
};
const quiet = async () => {
  setLink("normal");
  setCanvas(false);
  setPoke("");
  setChurn("off");
  await sleep(12_000);
};

const checks: Record<string, () => Promise<void>> = {
  async comment() {
    await quiet();
    const fleet = JSON.parse(readFileSync(join(root, "state/fleet.json"), "utf8"));
    const tasks: any[] = Object.values(fleet.tasks ?? fleet);
    const old = tasks
      .filter((t) => t?.project === "longitudehealth" && t.state === "done" && existsSync(join(root, "state/tasks", t.id, "canvas.final.html")))
      .sort((a, b) => String(a.since ?? "").localeCompare(String(b.since ?? "")))[0];
    if (!old) return verdict("comment", false, "no old done LH task with a final canvas in the copy");
    const text = "gate comment " + (Date.now() % 100000);
    comment(old.id, text);
    const t = Date.now(),
      ok = await until(
        async () => (await frame()).evaluate(([id, x]: string[]) => !!document.getElementById("t-" + id)?.textContent?.includes(x), [old.id, text]),
        30_000,
      );
    verdict("comment", ok, `card t-${old.id}: comment ${ok ? `shown after ${Date.now() - t} ms` : "missing after 30 s"}`);
  },
  async open() {
    await quiet();
    const id = await (await frame()).evaluate(() => document.querySelector("#g-done article.task:has(> details.lz)")?.id ?? "");
    if (!id) return verdict("open", false, "no finished card with a fold on the page");
    const size = async () =>
      (await frame()).evaluate(
        (id: string) => ({
          len: document.querySelector(`#${id} .lzb`)?.innerHTML.length ?? 0,
          open: !!(document.querySelector(`#${id} > details.lz`) as HTMLDetailsElement | null)?.open,
        }),
        id,
      );
    const t = Date.now();
    await click(`#${id} > details.lz > summary`);
    await until(
      async () => (await size()).len > 500 && !(await (await frame()).evaluate((id: string) => !!document.querySelector(`#${id} .fd-wait`), id)),
      15_000,
    );
    const ms = Date.now() - t,
      first = await size();
    setChurn("on");
    await sleep(20_000);
    const after = await size();
    verdict(
      "open",
      first.len > 500 && after.len === first.len && after.open,
      `${id}: ${first.len} chars inside after ${ms} ms; ${after.len} chars and ${after.open ? "still open" : "closed"} after 20 s of updates`,
    );
  },
  async cache() {
    await quiet();
    const picks: string[] = await (
      await frame()
    ).evaluate(() => {
      const of = (g: string, n: number) => [...document.querySelectorAll(`${g} article.task:has(details > summary)`)].slice(0, n).map((a) => a.id);
      return [...of("#g-done", 5), ...of("#g-you", 4), ...of("#g-running", 8)].slice(0, 10);
    });
    for (const id of picks) {
      await click(`#${id} details > summary`);
      await sleep(700);
      await settled();
    }
    await sleep(3000);
    const held = await holding();
    const mine = (await runningWithCanvas()).filter((i) => !held.includes(i))[0] ?? "";
    let own = false,
      otherBytes = -1,
      other = "";
    if (mine) {
      await click(`#${mine} .cv-d > summary`);
      await sleep(1000);
      await settled();
      const v0 = await version(mine);
      setPoke(mine.slice(2));
      setChurn("poke");
      own = await until(
        async () =>
          (await (await frame()).evaluate((id: string) => document.querySelector(`#${id} .cv-d`)?.textContent ?? "", mine)).includes(`version ${v0 + 2}`) ||
          (await version(mine)) >= v0 + 2,
        30_000,
      );
      setChurn("off");
      setPoke("");
      await sleep(8000);
      const now = await holding();
      other = (await runningWithCanvas()).filter((i) => !now.includes(i))[0] ?? "";
      if (other) {
        setPoke(other.slice(2));
        setChurn("poke");
        await sleep(5000);
        otherBytes = await bytesOver(20_000);
        setChurn("off");
        setPoke("");
      }
    }
    verdict(
      "cache",
      picks.length === 10 && held.length <= BUDGET.held && held.length > 0 && own && !!other && otherBytes <= BUDGET.otherKB * 1000,
      `opened ${picks.length}: ${held.length} cards hold their inside (budget ${BUDGET.held}); held card's canvas ${own ? "refreshed" : "did not refresh"} on its change; a change to a card not held: ${other ? KB(otherBytes) + " in 20 s" : "every running card already holds its inside"} (budget ${BUDGET.otherKB} KB)`,
    );
  },
  async changed() {
    await quiet();
    const id = (await runningWithCanvas()).at(-1);
    if (!id) return verdict("changed", false, "no running card with a canvas");
    setPoke(id.slice(2));
    setChurn("poke");
    await sleep(10_000);
    const v0 = await version(id);
    await (
      await frame()
    ).evaluate(() => {
      const w = window as any,
        hit = (w.__touched = new Set<string>());
      const clock = (n: Node) => !!(n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(".ck, [data-chg], [data-so], [data-ago], .st-send");
      w.__mo?.disconnect();
      w.__mo = new MutationObserver((list) => {
        for (const r of list) {
          if (clock(r.target)) continue;
          const t = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement!;
          const own = t.closest("article.task");
          if (own) hit.add(own.id);
          for (const n of [...r.addedNodes, ...r.removedNodes]) {
            if (n.nodeType !== 1) continue;
            const e = n as Element;
            if (e.matches("article.task")) hit.add(e.id);
            for (const a of e.querySelectorAll("article.task")) hit.add(a.id);
          }
        }
      });
      w.__mo.observe(document.getElementById("live")!, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    const bytes = await bytesOver(30_000);
    const touched: string[] = await (
      await frame()
    ).evaluate(() => {
      const w = window as any;
      w.__mo.disconnect();
      return [...w.__touched];
    });
    const v1 = await version(id);
    setChurn("off");
    setPoke("");
    const others = touched.filter((t) => t !== id);
    verdict(
      "changed",
      v1 > v0 && bytes <= BUDGET.changedKB * 1000 && others.length === 0,
      `${id} went from version ${v0} to ${v1} in 30 s: ${KB(bytes)} downloaded (budget ${BUDGET.changedKB} KB), ${others.length} other cards touched${others.length ? ` (${others.slice(0, 3)})` : ""}`,
    );
  },
  async idle() {
    await quiet();
    await sleep(20_000);
    const b = await bytesOver(MIN_S * 1000),
      per = (b * 60) / MIN_S;
    verdict("idle", per <= BUDGET.idleMB * 1e6, `${MB(per)} a minute with nothing changing (budget ${BUDGET.idleMB} MB)`);
  },
  async ticks() {
    await quiet();
    setChurn("ticks");
    await sleep(20_000);
    const b = await bytesOver(MIN_S * 1000),
      per = (b * 60) / MIN_S;
    setChurn("off");
    verdict("ticks", per <= BUDGET.ticksMB * 1e6, `${MB(per)} a minute with only clocks ticking (budget ${BUDGET.ticksMB} MB)`);
  },
  async busy() {
    await quiet();
    const id = (await runningWithCanvas())[0];
    if (!id) return verdict("busy", false, "no running card with a canvas");
    await focusView(id, true);
    setPoke(id.slice(2));
    setChurn("on");
    await sleep(20_000);
    await settled();
    const v0 = await version(id),
      b = await bytesOver(MIN_S * 1000),
      per = (b * 60) / MIN_S,
      v1 = await version(id);
    setChurn("off");
    setPoke("");
    await focusView(id, false);
    verdict(
      "busy",
      per <= BUDGET.busyMB * 1e6 && v1 > v0,
      `${MB(per)} a minute with crews working and ${id} in focus view, version ${v0} to ${v1} (budget ${BUDGET.busyMB} MB)`,
    );
  },
  async correct() {
    await quiet();
    const sel = (await runningWithCanvas())[0] ?? (await ids("#g-you article.task:has(.cv.has-full)")())[0];
    if (!sel) return verdict("correct", false, "no active card with a full canvas to select");
    setPoke(sel.slice(2));
    let folds = 0;
    for (const q of [
      "#g-parked article.task details.lz > summary",
      "#g-done article.task details.lz > summary",
      "#g-you article.task details.actx > summary",
      "#g-you article.task details.cv-d > summary",
    ])
      if (await click(q)) {
        folds++;
        await sleep(500);
      }
    await focusView(sel, true);
    await sleep(500);
    for (const q of [`#${sel} details:not([open]) > summary`, `#${sel} details:not([open]) > summary`])
      if (await click(q)) {
        folds++;
        await sleep(500);
      }
    await sleep(3000);
    const shape = async (): Promise<{ where: Record<string, string>; comments: number }> =>
      (await frame()).evaluate(() => ({
        where: Object.fromEntries([...document.querySelectorAll("#live article.task")].map((a) => [a.id, a.closest(".grp")?.id ?? ""])),
        comments: document.querySelectorAll("#live .trail").length,
      }));
    const before = await shape();
    let prev = before;
    const moved = new Set<string>();
    await watch([sel], "canvas");
    setChurn("mixed");
    for (const end = Date.now() + CORRECT_S * 1000; Date.now() < end;) {
      await sleep(3000);
      const now = await shape();
      for (const [id, g] of Object.entries(now.where)) if (prev.where[id] !== undefined && prev.where[id] !== g) moved.add(id);
      prev = now;
    }
    setChurn("poke");
    await sleep(9000); // the last changes touch only the selected card
    const m = await watched();
    setChurn("off");
    setPoke("");
    await sleep(8000);
    const f = await againstFresh("correct");
    await focusView(sel, false);
    verdict(
      "correct",
      folds > 0 && m.updates > CORRECT_S / 5 && moved.size > 0 && m.frames > 100 && m.bad === 0 && f.diffs === 0,
      `${sel} in focus view, ${folds} folds opened, ${m.updates} list changes (${moved.size} cards changed group, ${prev.comments - before.comments} new comment trails): hidden or without its canvas in ${m.bad} of ${m.frames} painted frames${m.first ? ` (first: ${m.first})` : ""}; ${f.diffs} of ${f.compared} parts differ from a fresh load${f.diffs ? ": " + f.examples.join(" | ").slice(0, 600) : ""}`,
    );
  },
  async recovery() {
    await quiet();
    const d0 = docs;
    setLink("cut");
    setChurn("burst");
    await sleep(40_000);
    setChurn("off");
    await sleep(6000);
    const b = wireBytes();
    setLink("normal");
    await sleep(40_000);
    const bytes = wireBytes() - b,
      reloads = docs - d0;
    const f = await againstFresh("recovery");
    verdict(
      "recovery",
      bytes <= BUDGET.recoveryMB * 1e6 && f.diffs === 0 && reloads === 0,
      `network gone for 46 s over about 80 crew changes: ${MB(bytes)} to catch up (budget ${BUDGET.recoveryMB} MB), ${reloads} page reloads; ${f.diffs} of ${f.compared} parts differ from a fresh load${f.diffs ? ": " + f.examples.join(" | ").slice(0, 600) : ""}`,
    );
  },
  async canvas() {
    await quiet();
    setChurn("on");
    await sleep(5000);
    const cards = await activeWithCanvas();
    await watch(cards, "canvas", false);
    setCanvas(true);
    await sleep(12_000);
    setCanvas(false);
    await sleep(15_000);
    const m = await watched();
    setChurn("off");
    verdict(
      "canvas",
      cards.length > 5 && m.frames > 100 && m.bad === 0,
      `${cards.length} active canvases over a 12 s canvas outage: one missing in ${m.bad} of ${m.frames} painted frames${m.first ? `; first: ${m.first}` : ""}`,
    );
  },
  async restart() {
    await quiet();
    const d0 = docs;
    let said = 0,
      resumed = 0,
      blank = 0,
      frames = 0,
      first = "";
    for (let i = 1; i <= 3; i++) {
      await watch([], "list");
      await stopServe();
      if (
        await until(
          async () =>
            (await frame()).evaluate(() =>
              [...document.querySelectorAll("main *")].some(
                (e) => e.children.length === 0 && /Reconnecting to the deck/.test(e.textContent ?? "") && e.getClientRects().length > 0,
              ),
            ),
          8000,
        )
      )
        said++;
      await startServe(true);
      await sleep(15_000);
      const m = await watched().catch(() => ({ frames: 0, bad: 1, first: "the frame was replaced" }));
      frames += m.frames;
      blank += m.bad;
      first ||= m.first;
      const id = (await runningWithCanvas())[0];
      if (id) {
        const v0 = await version(id);
        setPoke(id.slice(2));
        setChurn("poke");
        if (await until(async () => (await version(id)) > v0, 20_000)) resumed++;
        setChurn("off");
        setPoke("");
      }
      log("restart", i, "done");
    }
    verdict(
      "restart",
      docs - d0 === 0 && said === 3 && blank === 0 && resumed === 3,
      `3 plugin restarts: ${docs - d0} page reloads, "Reconnecting" shown in ${said}/3, updates resumed in ${resumed}/3, blank in ${blank} of ${frames} painted frames${first ? `; first: ${first}` : ""}`,
    );
  },
};

try {
  startLink();
  await sleep(500);
  url = await startServe(false);
  log("serve up", url);
  browser = await launch();
  setChurn("on");
  await sleep(3000);
  const o = await openCold(browser, url, CAP, () => {
    document.addEventListener("DOMContentLoaded", () => {
      if (document.getElementById("live")) console.log("PGDOC");
    });
  });
  ({ page } = o);
  page.on("console", (m: any) => {
    if (m.text() === "PGDOC") docs++;
  });
  page.on("pageerror", (e: Error) => log("PAGEERROR", e.message.slice(0, 200)));
  result.load = { cardMs: o.cardMs, sidebarMs: o.sidebarMs, bytes: o.bytes };
  if (CHECKS.includes("load"))
    verdict(
      "load",
      !!o.cardMs && !!o.sidebarMs && o.bytes <= BUDGET.loadMB * 1e6,
      `sidebar after ${o.sidebarMs} ms, first card after ${o.cardMs} ms, ${MB(o.bytes)} downloaded by then (budget ${BUDGET.loadMB} MB)`,
    );
  await frame();
  docs = 0;
  for (const name of CHECKS) {
    if (!checks[name]) continue;
    try {
      await checks[name]();
    } catch (e: any) {
      verdict(
        name,
        false,
        "check could not finish: " +
          String(e?.message ?? e)
            .split("\n")[0]
            .slice(0, 300),
      );
      await stopServe();
      url = await startServe(true);
    }
  }
} catch (e: any) {
  log("GATE ERROR", String(e?.stack ?? e).slice(0, 600));
  result.error = String(e);
  process.exitCode = 2;
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopAll();
  writeFileSync(join(DIR, `gate-${RUN}.json`), JSON.stringify(result, null, 2));
  writeFileSync(join(DIR, `gate-${RUN}.log`), lines.join("\n") + "\n");
  const failed = Object.entries(result.checks as Record<string, { ok: boolean }>)
    .filter(([, v]) => !v.ok)
    .map(([k]) => k);
  log(result.error ? "GATE ERROR (nothing measured)" : failed.length ? `GATE FAILED (${failed.length}): ${failed.join(", ")}` : "GATE PASSED");
  if (failed.length && !process.exitCode) process.exitCode = 1;
  process.exit(process.exitCode ?? 0);
}
