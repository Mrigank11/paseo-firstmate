// `npm run e2e`: the fast end-to-end set, Chrome only. Scratch files go on disk (E2E_TMP, default ~/.cache/deck-e2e), never
// the RAM-backed /tmp, and Chrome for Testing gets a writable XDG_CONFIG_HOME (it crashes on launch without one).
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = process.env.E2E_TMP ?? join(homedir(), ".cache", "deck-e2e");
mkdirSync(join(tmp, "xdg"), { recursive: true });
const files = readdirSync(here).filter((f) => f.endsWith(".e2e.ts")).sort().map((f) => join(here, f));
const t0 = Date.now();
const r = spawnSync(process.execPath, ["--test", "--test-timeout=60000", ...process.argv.slice(2), ...files], {
  stdio: "inherit",
  env: { ...process.env, TMPDIR: tmp, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? join(tmp, "xdg") },
});
console.log(`e2e wall time: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(r.status ?? 1);
