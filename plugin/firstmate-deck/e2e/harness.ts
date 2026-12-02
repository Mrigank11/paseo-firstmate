// Shared rig for the fast end-to-end set. Real: the Deck (render, feed websocket, inbox, relay), the page file and the browser.
// Faked, because they live outside this repo: Paseo (the SDK handle, test/fake-paseo.ts) and Lavish (it only carries the captain's
// queued prompt from the page to Deck.ingest). Every test builds its own root under os.tmpdir(), so tests never share state.
// Never reach the captain's real Lavish or Paseo CLI: no page session here is "open", and these are dead ends if one were.
process.env.LAVISH_AXI_BIN = "/nonexistent/lavish-axi.mjs";
process.env.LAVISH_AXI_PORT = "1";
process.env.PASEO_BIN = "/nonexistent/paseo";
process.env.TZ = "UTC";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { Deck, type DeckOpts } from "../server/runtime.ts";
import { CliPort } from "../server/paseo-cli.ts";
import { PortSelector, SdkPort } from "../server/paseo-port.ts";
import { FakeHosts, FakeWorld, fakePaseo, type FakeAgent } from "../test/fake-paseo.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait on a real condition (never a fixed delay): polls fast, fails loudly with `what` when it never holds. */
export async function until(cond: () => boolean | Promise<boolean>, what: string | (() => string), ms = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error("never became true: " + (typeof what === "function" ? what() : what)); await sleep(5); }
}
const freePort = () => new Promise<number>((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });

export type Rig = Awaited<ReturnType<typeof rig>>;
export type Task = Record<string, unknown> & { id: string };

/** A project "demo" in a fresh root, a daemon with a labelled first mate and one agent per task that names one, and a running deck. */
export async function rig(tasks: Task[], o: { agents?: FakeAgent[]; hosts?: FakeHosts; deck?: Partial<DeckOpts>; files?: Record<string, string>; canvas?: string; ttlMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "e2e-root-"));
  const pdir = join(root, "state", "projects", "demo");
  mkdirSync(pdir, { recursive: true });
  writeFileSync(join(pdir, "project.json"), JSON.stringify({ title: "Demo" }));
  writeFileSync(join(root, "state", "fleet.json"), JSON.stringify({ version: 2, tasks }));
  for (const [f, text] of Object.entries(o.files ?? {})) { mkdirSync(join(root, f, ".."), { recursive: true }); writeFileSync(join(root, f), text); }
  const world = new FakeWorld().add({ id: "fm-1", status: "idle", labels: { firstmate: "true" } }, ...(o.agents ?? []));
  const exec = async (args: string[]) => {
    const live = [...world.agents.values()].filter((a) => !a.archivedAt);
    if (args[0] === "status") return JSON.stringify({ listen: "127.0.0.1:1", serverId: "srv" });
    if (args[0] === "ls") return JSON.stringify(live.map((a) => ({ id: a.id, status: a.status })));
    if (args[0] === "inspect") return JSON.stringify({ CreatedAt: "2026-10-21T10:00:00Z" });
    throw new Error("unexpected paseo " + args.join(" "));
  };
  const ports = new PortSelector(new CliPort(exec), () => {}, o.ttlMs === undefined ? undefined : (api) => new SdkPort(api, { root: () => root, ttlMs: o.ttlMs, patienceMs: 100, timeoutMs: 600 }));
  ports.capture({ paseo: fakePaseo(world, o.hosts) }, "e2e");
  const port = await freePort();
  const deck = new Deck({ exec, ports, batchMs: 20, holdMs: 1, tailnetIp: async () => "", ...o.deck, readConfig: async () => ({ root, firstmateLabel: "firstmate=true", readMarksPort: port, canvasUrl: o.canvas ?? "off", lavishPort: "1", lavishStateDir: join(root, "lavish") }) });
  await deck.start();
  const pageFile = join(pdir, "page.html");
  await until(() => existsSync(pageFile) && /"key":"[0-9a-f]{32}"/.test(readFileSync(pageFile, "utf8")), "the deck wrote its page");
  const rewrite = (next: Task[]) => writeFileSync(join(root, "state", "fleet.json"), JSON.stringify({ version: 2, tasks: next }));
  const inbox = () => { try { return readFileSync(join(pdir, "inbox.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  /** What `bin/page reply` does: the first mate answers every delivered comment (the inbox file is rewritten from outside). */
  const markAnswered = () => {
    const f = join(pdir, "inbox.jsonl");
    writeFileSync(join(pdir, ".inbox.tmp"), readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.stringify({ ...JSON.parse(l), answered: true }) + "\n").join(""));
    renameSync(join(pdir, ".inbox.tmp"), f);
  };
  /** The deck process goes away and a new one starts on the same files and port (a plugin reload). */
  const restart = async () => {
    deck.stop();
    const next = new Deck({ exec, ports, batchMs: 20, holdMs: 1, tailnetIp: async () => "", ...o.deck, readConfig: async () => ({ root, firstmateLabel: "firstmate=true", readMarksPort: port, canvasUrl: o.canvas ?? "off", lavishPort: "1", lavishStateDir: join(root, "lavish") }) });
    await next.start();
    out.deck = next; out.stop = () => next.stop();
    return next;
  };
  const out = { root, pdir, world, deck, port, pageFile, rewrite, inbox, markAnswered, restart, stop: () => deck.stop(), ports };
  return out;
}

let shared: Browser | undefined;
function chromeForTesting(): string | undefined {
  const dir = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(dir)) return undefined;
  const builds = readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  return builds.map((d) => join(dir, d, "chrome-linux64", "chrome")).find((p) => existsSync(p));
}
/** One Chrome for the whole file (this machine is low on RAM). XDG_CONFIG_HOME must be writable or Chrome for Testing dies on launch. */
export async function chrome(): Promise<Browser> {
  if (shared) return shared;
  const xdg = join(tmpdir(), "e2e-xdg");
  mkdirSync(xdg, { recursive: true });
  shared = await chromium.launch({ executablePath: chromeForTesting(), env: { ...process.env, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? xdg } as Record<string, string> });
  return shared;
}
export async function closeChrome(): Promise<void> { await shared?.close(); shared = undefined; }

/** What the page needs from Lavish: queuePrompt hands the captain's prompt to the deck (Lavish's own poll does that in production). */
const LAVISH = () => {
  const w = window as any;
  w.__held = []; w.__meta = [];
  // a test can hold what the captain queued (Lavish keeps it until it is sent) and send it later
  w.__release = () => { for (const p of w.__held.splice(0)) void w.__ingest([p]); };
  // Lavish's comment pop-up (an open shadow root holding .lavish-annotation-card), as 0.1.x draws it. Queue hands the text to the deck.
  w.annotate = (el: Element) => {
    let host = document.querySelector(".lavish-annotation-root") as HTMLElement | null;
    if (!host) { host = document.createElement("div"); host.className = "lavish-annotation-root"; document.documentElement.appendChild(host); host.attachShadow({ mode: "open" }); }
    const sh = host.shadowRoot!;
    sh.querySelectorAll(".lavish-annotation-card").forEach((c) => c.remove());
    document.querySelectorAll("[style*=lavish-annotate-outline]").forEach((o) => ((o as HTMLElement).style.outline = ""));
    (el as HTMLElement).style.outline = "var(--lavish-annotate-outline,2px solid #f4c95d)";
    const card = document.createElement("div"); card.className = "lavish-annotation-card";
    card.innerHTML = '<div class="lavish-heading">Annotate</div><textarea placeholder="Tell the agent what to change..."></textarea><div class="lavish-attachments" data-attachments hidden></div><div class="lavish-hint">Enter to queue</div><div class="lavish-row"><button class="lavish-cancel" type="button">Cancel</button><button class="lavish-send" type="button">Queue</button></div>';
    sh.appendChild(card);
    const ta = card.querySelector("textarea")!;
    card.querySelector(".lavish-send")!.addEventListener("click", () => { const t = ta.value.trim(); if (t) { const id = (el.closest("[id]") as HTMLElement).id; void w.__ingest([{ prompt: t, selector: "#" + id }]); card.remove(); } });
  };
  w.lavish = {
    queuePrompt: (prompt: string, o: any) => { // Lavish folds the data into the prompt text (relay.ts parseChoice reads it back)
      const p = { prompt: o?.data ? prompt + "\n\nContext data:\n" + JSON.stringify(o.data, null, 2) : prompt, selector: o?.element?.id ? "#" + o.element.id : "body" }; if (w.__hold) w.__held.push(p); else void w.__ingest([p]); },
    sendQueuedPrompts: () => {}, setDocumentMeta: (m: any) => w.__meta.push(m),
  };
};

/** The real page file open in Chrome, its websocket talking to the real deck. */
export async function openPage(r: Rig, o: { viewport?: { width: number; height: number } } = {}): Promise<Page & { errors: string[] }> {
  const page = (await (await chrome()).newPage({ viewport: o.viewport ?? { width: 1000, height: 800 }, timezoneId: "UTC" })) as Page & { errors: string[] };
  page.errors = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.exposeFunction("__ingest", (prompts: { prompt: string; selector: string }[]) => r.deck.ingest("demo", prompts));
  await page.addInitScript(LAVISH);
  await page.goto("file://" + r.pageFile);
  await page.waitForSelector("#live article.task", { state: "attached", timeout: 10_000 });
  return page;
}
export const text = (page: Page, q: string) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim() ?? null, q);
