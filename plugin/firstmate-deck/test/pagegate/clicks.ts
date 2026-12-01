// Click check, in headless Firefox: with Lavish's Annotate switch off, a link on a card that leaves the page opens a new tab
// and the page and its task list (sidebar) stay. Lavish frames the page in a sandbox, so only a real click in a real browser shows this.
// The same scratch deck and Lavish as gate.ts (serve.ts behind slowlink.ts), crews idle so cards do not move under the mouse.
// usage: PG_RUN=clicks PG_PLAYWRIGHT=<playwright-core dir> node clicks.ts   (exit 1 when a link fails)
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIR, frameWith, log, pass, RUN, setChurn, sleep, startLink, startServe, stopAll } from "./lib.ts";

const LINKS = [
  { name: "card title", q: ".ttl a", opensTab: true },
  { name: "Open canvas", q: "a.cv-open", opensTab: true },
  { name: "Open in Paseo", q: ".cv-links a.open", opensTab: true },
  // a paseo:// address goes to the desktop app, so a headless browser need not show a tab for it
  { name: "app ↗", q: ".cv-links a.app-open", opensTab: false },
];
const result: Record<string, { ok: boolean; detail: string }> = {};
let browser: any;
try {
  startLink();
  await sleep(500);
  const url = await startServe(false);
  await sleep(4000);
  setChurn("off");
  const { firefox } = createRequire(import.meta.url)(process.env.PG_PLAYWRIGHT ?? "/home/mrigank/projects/mboard/web/node_modules/playwright-core");
  const xdg = join(DIR, "xdg");
  mkdirSync(xdg, { recursive: true });
  browser = await firefox.launch({ headless: true, env: { ...process.env, XDG_CONFIG_HOME: xdg, XDG_CACHE_HOME: xdg, XDG_DATA_HOME: xdg } });
  for (const link of LINKS) {
    // a fresh tab per link: a failing click takes the page with it
    const ctx = await browser.newContext({ viewport: { width: 1710, height: 960 } });
    const page = await ctx.newPage();
    try {
      await page.goto(url, { waitUntil: "commit" });
      await pass(page);
      let frame = await frameWith(page);
      // a running crew's card, picked in the list, once its canvas has arrived
      const id: string = await frame.evaluate(() => document.querySelector("#g-running article.task")!.id);
      await frame.click(`#tn-fl .tn-a[data-t="${id}"]`);
      await frameWith(page, `[id="${id}"] .cv-links a.cv-open`, 30_000);
      await sleep(1500);
      await pass(page);
      await page.click("#annotation");
      if ((await page.getAttribute("#annotation", "aria-pressed")) !== "false") throw new Error("Annotate did not switch off");
      await sleep(500);
      const target = frame.locator(`[id="${id}"] ${link.q}`).locator("visible=true").first();
      if (!(await target.count())) {
        result[link.name] = { ok: false, detail: `no such link on ${id}` };
        continue;
      }
      const tabs: any[] = [];
      ctx.on("page", (p: any) => tabs.push(p));
      const box = await target.boundingBox();
      await page.mouse.click(box.x + Math.min(30, box.width / 2), box.y + Math.min(10, box.height / 2));
      await sleep(4000);
      let stayed = false,
        sidebar = false;
      for (const f of page.frames()) {
        const seen = await f
          .evaluate(
            (i: string) => ({
              card: !!document.getElementById(i)?.getClientRects().length,
              list: [...document.querySelectorAll("#tn-fl .tn-a")].some((a) => a.getClientRects().length > 0),
            }),
            id,
          )
          .catch(() => null);
        stayed ||= !!seen?.card;
        sidebar ||= !!seen?.list;
      }
      const newTab = tabs.length > 0;
      result[link.name] = {
        ok: stayed && sidebar && (newTab || !link.opensTab),
        detail: `${id}: page ${stayed ? "stayed" : "GONE"}, sidebar ${sidebar ? "stayed" : "GONE"}, ${newTab ? "new tab" : "no new tab"}`,
      };
    } catch (e: any) {
      result[link.name] = { ok: false, detail: String(e?.message ?? e).slice(0, 300) };
    } finally {
      await ctx.close();
    }
  }
} catch (e: any) {
  result.run = { ok: false, detail: String(e?.stack ?? e).slice(0, 600) };
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopAll();
}
for (const [name, r] of Object.entries(result)) log(r.ok ? "PASS" : "FAIL", name, r.detail);
writeFileSync(join(DIR, `clicks-${RUN}.json`), JSON.stringify(result, null, 1));
process.exit(Object.values(result).every((r) => r.ok) ? 0 : 1);
