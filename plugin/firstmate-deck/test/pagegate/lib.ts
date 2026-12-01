// Shared by the page gate and the measurement run: start the slow link and the gate server, one headless Chrome, and the
// helpers that look inside the Lavish page frame. All traffic goes through slowlink.ts, so bytes are counted on the wire.
import { createRequire } from "node:module";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, rmSync, appendFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));
export const DIR = process.env.PG_DIR ?? join(here, "..", "..", "..", "..", ".isolated", "deck-page-lazy-build");
export const RUN = process.env.PG_RUN ?? "gate";
export const LPORT = process.env.PG_LPORT ?? "4561",
  MPORT = process.env.PG_MPORT ?? "4562",
  CPORT = process.env.PG_CPORT ?? "4563";
export const PUBLIC = process.env.PG_PUBLIC ?? "127.0.0.2";
export const urlFile = join(DIR, `url-${RUN}.txt`),
  churnFile = join(DIR, `churn-${RUN}`),
  linkFile = join(DIR, `link-${RUN}`),
  statsFile = join(DIR, `stats-${RUN}.json`),
  root = join(DIR, `root-${RUN}`);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
export const lines: string[] = [];
export const log = (...a: unknown[]) => {
  const s = ((Date.now() - t0) / 1000).toFixed(0).padStart(5) + "s " + a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
  lines.push(s);
  console.log(s);
};

export type Churn = "on" | "off" | "mixed" | "burst" | "poke" | "ticks";
export const setChurn = (mode: Churn) => writeFileSync(churnFile, mode);
export const setLink = (mode: "normal" | "slow4g" | "3g" | "cut") => writeFileSync(linkFile, mode);
export const setCanvas = (down: boolean) => writeFileSync(join(DIR, `canvas-${RUN}`), down ? "down" : "up");
export const setPoke = (task: string) => writeFileSync(join(DIR, `poke-${RUN}`), task);
/** A captain comment on a task card, written where the deck reads it. */
export const comment = (task: string, text: string) =>
  appendFileSync(
    join(root, "state/projects/longitudehealth/inbox.jsonl"),
    JSON.stringify({
      id: "c-pg-" + Date.now().toString(36),
      at: new Date().toISOString(),
      project: "longitudehealth",
      prompt: { uid: "9999", prompt: text, selector: `article#t-${task}`, tag: "article", text: "x" },
      delivered: true,
      answered: false,
      target: `t-${task}`,
      text,
    }) + "\n",
  );
/** Bytes the slow link has carried so far, both directions, both servers. */
export const wireBytes = (): number => {
  try {
    return Object.values<any>(JSON.parse(readFileSync(statsFile, "utf8"))).reduce((s, c) => s + c.up + c.down, 0);
  } catch {
    return 0;
  }
};

let link: ChildProcess | null = null,
  srv: ChildProcess | null = null;
const env = () => ({
  ...process.env,
  PG_DIR: DIR,
  PG_RUN: RUN,
  PG_LPORT: LPORT,
  PG_MPORT: MPORT,
  PG_CPORT: CPORT,
  PG_PUBLIC: PUBLIC,
  TMPDIR: process.env.TMPDIR ?? join(DIR, "tmp"),
});
export function startLink(): void {
  mkdirSync(DIR, { recursive: true });
  setLink("normal");
  rmSync(statsFile, { force: true });
  const forward = PUBLIC.split(",")
    .flatMap((h) => [LPORT, MPORT].map((p) => `${h}:${p}>127.0.0.1:${p}`))
    .join(",");
  link = spawn("node", [join(here, "slowlink.ts")], { env: { ...env(), PG_FORWARD: forward, PG_LINK_FILE: linkFile, PG_STATS_FILE: statsFile } });
  link.stderr!.on("data", (d) => log("[link err]", String(d).slice(0, 300)));
}
export async function startServe(keep: boolean): Promise<string> {
  rmSync(urlFile, { force: true });
  srv = spawn("node", [join(here, "serve.ts")], { env: { ...env(), ...(keep ? { KEEP: "1" } : {}) } });
  srv.stdout!.on("data", (d) => {
    for (const l of String(d).split("\n")) if (/URL|\[deck\]/.test(l) && process.env.GATE_VERBOSE) log("[serve]", l.slice(0, 160));
  });
  srv.stderr!.on("data", (d) => log("[serve err]", String(d).slice(0, 300)));
  for (let i = 0; i < 240 && !existsSync(urlFile); i++) await sleep(500);
  if (!existsSync(urlFile)) throw new Error("serve.ts did not come up");
  return readFileSync(urlFile, "utf8").trim();
}
export async function stopServe(): Promise<void> {
  srv?.kill("SIGTERM");
  await sleep(1000);
  srv = null;
}
export async function stopAll(): Promise<void> {
  await stopServe();
  link?.kill("SIGTERM");
  link = null;
  spawn("pkill", ["-f", "server.mjs server --port " + LPORT]);
}

export async function launch(): Promise<any> {
  const { chromium } = createRequire(import.meta.url)(process.env.PG_PLAYWRIGHT ?? "/home/mrigank/projects/confcall/node_modules/playwright-core");
  const xdg = join(DIR, "xdg"),
    tmp = process.env.PG_CHROME_TMP ?? join(process.env.HOME!, ".pgt-deck-page-lazy-build");
  mkdirSync(xdg, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  return chromium.launch({
    executablePath: process.env.PG_CHROME ?? "/home/mrigank/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
    env: { ...process.env, XDG_CONFIG_HOME: xdg, TMPDIR: tmp },
    args: ["--headless=new", "--disable-dev-shm-usage"],
  });
}

/** Lavish's layout gate can cover the page on a first visit: click through it. */
export const pass = async (page: any) => {
  const g = await page.$("#layoutGateAction");
  if (g && (await g.isVisible().catch(() => false))) await g.click().catch(() => {});
};
/** The artifact frame once `need` matches in it. */
export async function frameWith(page: any, need = "#live article.task", ms = 60_000): Promise<any> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    for (const f of page.frames()) {
      try {
        if (await f.evaluate((q: string) => !!document.querySelector(q), need)) return f;
      } catch {}
    }
    await sleep(100);
  }
  throw new Error(`page frame with ${need} did not appear`);
}
/** A cold tab (no cache, no stored state): when the sidebar and the first card were on screen, and the bytes by then. */
export async function openCold(
  browser: any,
  url: string,
  cap: number,
  init?: () => void,
): Promise<{ ctx: any; page: any; frame: any; sidebarMs: number; cardMs: number; bytes: number }> {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const b0 = wireBytes(),
    t0 = Date.now();
  await page.goto(url, { waitUntil: "commit", timeout: cap });
  let sidebarMs = 0,
    cardMs = 0,
    frame: any;
  for (const end = t0 + cap; Date.now() < end && !(sidebarMs && cardMs); await sleep(100)) {
    await pass(page);
    for (const f of page.frames()) {
      try {
        const v = await f.evaluate(() => {
          const seen = (q: string) => [...document.querySelectorAll(q)].some((e) => e.getClientRects().length > 0);
          return {
            nav: document.querySelectorAll("#tn-fl .tn-a").length > 0 && seen("#tn-fl .tn-h, #tn-bds .tn-bd, #tn-bar"),
            card: seen("#live article.task"),
          };
        });
        if (v.nav && !sidebarMs) sidebarMs = Date.now() - t0;
        if (v.card && !cardMs) {
          cardMs = Date.now() - t0;
          frame = f;
        }
      } catch {}
    }
  }
  const bytes = wireBytes() - b0; // what the tab had downloaded by the time both were on screen
  await sleep(300);
  return { ctx, page, frame, sidebarMs, cardMs, bytes };
}
