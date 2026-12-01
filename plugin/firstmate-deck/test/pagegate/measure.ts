// What the captain's tab pays, on a normal link and on throttled ones, over the LH-sized copy with crews changing:
// time to the sidebar and to the first card, bytes to get there, how long a change takes to show, and bytes a minute.
// Runs the same way on any build of the deck (PG_SERVER picks another checkout's server directory).
// usage: PG_RUN=before node measure.ts   env: PG_DIR, PG_PROFILES=normal,slow4g,3g PG_SAMPLES=3 PG_MINUTE_S=60 PG_CAP_S=240
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { comment, DIR, launch, log, lines, openCold, RUN, setChurn, setLink, sleep, startLink, startServe, stopAll, wireBytes } from "./lib.ts";

const profiles = (process.env.PG_PROFILES ?? "normal,slow4g,3g").split(",") as ("normal" | "slow4g" | "3g")[];
const SAMPLES = +(process.env.PG_SAMPLES ?? 3),
  MINUTE_S = +(process.env.PG_MINUTE_S ?? 60),
  CAP = +(process.env.PG_CAP_S ?? 240) * 1000;
const out: Record<string, any> = { run: RUN, profiles: {} };
let browser: any;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

try {
  startLink();
  await sleep(500);
  const url = await startServe(false);
  log("serve up", url);
  browser = await launch();
  for (const p of profiles) {
    setLink(p);
    setChurn("on");
    await sleep(2000);
    const o = await openCold(browser, url, CAP);
    const r: any = { sidebarMs: o.sidebarMs || `>${CAP}`, cardMs: o.cardMs || `>${CAP}`, loadBytes: o.bytes, update: [] as (number | string)[] };
    log(p, "load", r);
    if (o.frame) {
      const task = await o.frame.evaluate(
        () => (document.querySelector("#g-running article.task") ?? document.querySelector("#g-you article.task"))?.id.slice(2) ?? "",
      );
      for (let i = 0; i < SAMPLES; i++) {
        const text = `pg latency ${p} ${i} ${Date.now() % 100000}`;
        const t = Date.now();
        comment(task, text);
        let seen = 0;
        while (!seen && Date.now() - t < CAP) {
          if (await o.frame.evaluate((x: string) => !!document.getElementById("live")?.textContent?.includes(x), text).catch(() => false))
            seen = Date.now() - t;
          else await sleep(100);
        }
        r.update.push(seen || `>${CAP}`);
        log(p, "update", task, seen || "not seen");
        await sleep(3000);
      }
      const nums = r.update.filter((x: unknown) => typeof x === "number") as number[];
      r.updateMedianMs = nums.length === r.update.length ? median(nums) : `>${CAP}`;
    }
    out.profiles[p] = r;
    await o.ctx.close();
  }
  setLink("normal");
  setChurn("off");
  const o = await openCold(browser, url, CAP);
  for (const mode of ["off", "ticks", "on"] as const) {
    setChurn(mode);
    await sleep(25_000);
    const b = wireBytes();
    await sleep(MINUTE_S * 1000);
    out[mode === "off" ? "idlePerMin" : mode === "ticks" ? "ticksPerMin" : "busyPerMin"] = Math.round(((wireBytes() - b) * 60) / MINUTE_S);
    log("bytes a minute", mode, out);
  }
  await o.ctx.close();
} catch (e: any) {
  log("MEASURE ERROR", String(e?.stack ?? e).slice(0, 600));
  out.error = String(e);
  process.exitCode = 2;
} finally {
  try {
    await browser?.close();
  } catch {}
  await stopAll();
  writeFileSync(join(DIR, `measure-${RUN}.json`), JSON.stringify(out, null, 2));
  writeFileSync(join(DIR, `measure-${RUN}.log`), lines.join("\n") + "\n");
  console.log(JSON.stringify(out, null, 2));
  process.exit(process.exitCode ?? 0);
}
