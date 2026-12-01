// Copies a first mate's state (read only) into <dir>/data for the page gate: the LH project, every task's files and the
// crew screenshots. The copy carries nothing that points at the live setup: no Lavish URL, no repo path.
// usage: PG_DIR=<scratch dir> node prepare.ts [firstmate root]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.env.PG_DIR;
if (!DIR) throw new Error("set PG_DIR");
const from = process.argv[2] ?? "/home/mrigank/projects/llm-exp/paseo-firstmate";
const data = join(DIR, "data");
rmSync(data, { recursive: true, force: true });
mkdirSync(join(data, "state/projects"), { recursive: true });
for (const f of ["fleet.json", "fleet-archive.jsonl", "tasks", "assets", "projects/longitudehealth"]) {
  const src = join(from, "state", f);
  if (existsSync(src)) cpSync(src, join(data, "state", f), { recursive: true, filter: (s) => !s.endsWith(".tmp") && !s.endsWith(".lock") });
}
const edit = (file: string, change: (j: any) => void) => {
  const p = join(data, "state/projects/longitudehealth", file);
  const j = JSON.parse(readFileSync(p, "utf8"));
  change(j);
  writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
};
edit("project.json", (j) => {
  j.repo = "";
});
edit("page.json", (j) => {
  for (const k of ["lavishUrl", "lavishPort", "lavishStateDir", "pluginRoot", "canvasUrl", "canvasDir", "openRows"]) delete j[k];
  j.session = "open";
});
const css = await fetch("http://127.0.0.1:6790/api/fm/css?theme=light").then((r) => r.text());
writeFileSync(join(DIR, "canvas.css"), css);
console.log("copied", from, "->", data);
