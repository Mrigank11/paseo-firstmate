// Deterministic renderer of the page file (the frame; the plugin pushes the data): node render-cli.ts <firstmateRoot> <project> [--out <file>] [--agents <agents.json>]
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { loadProject } from "./state.ts";
import { assetDir, resolveAssets } from "./asset-store.ts";
import { renderProject, type AgentView } from "./render.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v) {
    console.error(`${name} needs a value`);
    process.exit(2);
  }
  args.splice(i, 2);
  return v;
};
const out = flag("--out");
const agentsFile = flag("--agents");
const [root, project] = args;
if (!root || !project || args.length > 2) {
  console.error("usage: render-cli.ts <firstmateRoot> <project> [--out <file>] [--agents <agents.json>]");
  process.exit(2);
}

try {
  const model = loadProject(resolve(root), project);
  const agents: Record<string, AgentView> = agentsFile ? JSON.parse(readFileSync(agentsFile, "utf8")) : {};
  const target = resolve(out ?? model.page ?? join(root, "state", "projects", project, "page.html"));
  const now = new Date();
  const r = renderProject(model, agents, {
    now,
    tickSeconds: 1,
    paseoAgentUrl: (id) => `${process.env.PASEO_WEB_URL ?? "http://localhost:6767/agent/"}${id}`,
  });
  mkdirSync(dirname(target), { recursive: true });
  // atomic: Lavish and the plugin never see a half-written file
  const tmp = join(dirname(target), "." + basename(target) + "." + process.pid + "." + randomBytes(4).toString("hex") + ".tmp");
  // only the frame: the running plugin's web server sends the page its tasks
  writeFileSync(tmp, resolveAssets(r.page, "", assetDir(resolve(root))));
  renameSync(tmp, target);
  console.log(`wrote ${target} (signature ${r.signature.slice(0, 12)})`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
