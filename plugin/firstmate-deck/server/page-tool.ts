// Deterministic helper behind bin/page: scaffold, page.json, inbox and section-note edits.
//   page-tool.ts scaffold <root> <project> [--repo R] [--title T] [--page P]
//   page-tool.ts page-path <root> <project>
//   page-tool.ts session <root> <project> <url>
//   page-tool.ts answered <root> <project> [ids]  (prints how many entries were marked; ids = comma list, default every delivered one)
//   page-tool.ts delivered-ids <root> <project> [tasks]   (comma list of the delivered, unanswered comment ids: what a reply is about to answer; tasks = comma list narrows it to comments on those tasks)
//   page-tool.ts choices <root> <project> [ids]   (one line per delivered, unanswered, non-stale option click: "<task> <askId> <commentId>")
//   page-tool.ts note <root> <project> <section> <text>
//   page-tool.ts status <root> [project]          (env PAGE_PLUGIN_STATUS names the plugin state)
//   page-tool.ts claim <root> <agentId> [project] (writes state/projects/<project>/claim.json, or without a project state/firstmate.json, the checkout-wide fallback)
//   page-tool.ts claimed <root> [project]         (prints the agent id holding the project claim, else the checkout claim; nothing when none)
//   page-tool.ts stalled <root> <seconds>        (prints the open projects the plugin has not rendered for that long; not those with a load error)
//   page-tool.ts load-errors <root>               (prints "<project>: <file>: <why>" for every project whose state files cannot be read)
//   page-tool.ts stop <root> <project>            (page.json session -> "stopped": the plugin stops polling and rendering that page)
//   page-tool.ts section-set <root> <project> <name> (--html-file F|--md-file F)   (replace sections/<name>.html or .md; "unchanged" when identical)
//   page-tool.ts configure <root> <project> <json>   (merge top-level keys into project.json; "unchanged" when nothing differs)
//   page-tool.ts marks-set <root> <project> <json>   (merge {"o":{..},"r":{..}} into ui-state.json, the read marks the plugin serves)
//   page-tool.ts lavish-cfg <root> [project]      (prints the plugin's Lavish port/state dir as shell lines, if known)
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateUi } from "./marks-server.ts";
import { cleanUi } from "./marks.ts";
import { claimedId, projectClaimedId } from "./claims.ts";
import { stages } from "./stage-data.ts";
import { askIdOf, inboxPath, pageJsonPath, patchPageJson, projectDir, readInbox, readPageJson, updateInbox, writeAtomic } from "./store.ts";

const SECTIONS: Record<string, string> = {
  endpoints: "No endpoints or credentials recorded yet.",
  flags: "No flags recorded yet.",
  code: "No local code changes recorded yet.",
  decisions: "No decisions recorded yet.",
  how: "How this project runs is not written down yet.",
};

function die(msg: string): never {
  console.error(`page: ${msg}`);
  process.exit(1);
}

function slug(p: string | undefined): string {
  if (!p || !/^[a-z0-9][a-z0-9-]*$/.test(p)) die(`bad project slug '${p ?? ""}' (lowercase letters, digits, dashes)`);
  return p;
}

function takeFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined) die(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

function pagePath(root: string, project: string): string {
  try {
    const cfg = JSON.parse(readFileSync(join(projectDir(root, project), "project.json"), "utf8"));
    if (typeof cfg.page === "string" && cfg.page) return cfg.page;
  } catch {}
  return join(projectDir(root, project), "page.html");
}

const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function scaffold(root: string, project: string, args: string[]): void {
  const repo = takeFlag(args, "--repo");
  const title = takeFlag(args, "--title");
  const page = takeFlag(args, "--page");
  if (page && !page.startsWith("/")) die("--page must be an absolute path");
  const dir = projectDir(root, project);
  const cfgFile = join(dir, "project.json");
  mkdirSync(join(dir, "sections"), { recursive: true });
  let cfg: any;
  if (existsSync(cfgFile)) {
    try {
      cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
    } catch {
      die(`${cfgFile}: invalid JSON`);
    }
  } else {
    cfg = { title: project, sections: Object.keys(SECTIONS) };
    for (const [name, line] of Object.entries(SECTIONS)) {
      const f = join(dir, "sections", `${name}.md`);
      if (!existsSync(f)) writeFileSync(f, line + "\n");
    }
  }
  const before = JSON.stringify(cfg);
  if (title) cfg.title = title;
  if (repo) cfg.repo = repo;
  if (page) cfg.page = page;
  if (!existsSync(cfgFile) || JSON.stringify(cfg) !== before) writeAtomic(cfgFile, JSON.stringify(cfg, null, 2) + "\n");
}

const ago = (iso: string | null | undefined): string => {
  const t = Date.parse(iso ?? "");
  if (isNaN(t)) return "-";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};
const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Who this page's comments go to by claim: "<agent>" (its own), "<agent> (checkout)" (the fallback) or "-" (label fallback / nobody). */
function claimLabel(root: string, project: string): string {
  const own = projectClaimedId(root, project);
  if (own) return own;
  const wide = claimedId(root);
  return wide ? `${wide} (checkout)` : "-";
}

/** Drift flags per project (tasks with no project under ""), from the same stage engine the page uses. null when Paseo cannot be asked. */
async function driftByProject(root: string): Promise<Map<string, number> | null> {
  try {
    const out = new Map<string, number>();
    for (const r of await stages(root)) {
      const bad = r.flags.filter((f) => f.drift);
      if (!bad.length) continue;
      out.set(r.project ?? "", (out.get(r.project ?? "") ?? 0) + bad.length);
      console.error(`drift: ${r.id}${r.project ? ` (${r.project})` : ""} is ${r.stage}: ${bad.map((f) => f.text).join("; ")}`);
    }
    return out;
  } catch (e) {
    console.error(`warning: drift not computed: ${(e as Error).message}`);
    return null;
  }
}

async function status(root: string, only?: string): Promise<void> {
  const base = join(root, "state", "projects");
  const names = (only ? [only] : existsSync(base) ? readdirSync(base) : []).filter((n) => existsSync(join(base, n, "project.json")));
  const plugin = process.env.PAGE_PLUGIN_STATUS || "unknown";
  const mine = real(root);
  const drift = names.length ? await driftByProject(root) : null;
  const rows = [
    ["PROJECT", "CLAIM", "SESSION", "LISTENER", "BANNER", "RENDERED", "PLUGIN ROOT", "UNDELIVERED", "DRIFT", "LAST DELIVERY", "PLUGIN", "URL", "LOAD ERROR"],
  ];
  for (const n of names) {
    const pj = readPageJson(pageJsonPath(root, n));
    const und = readInbox(inboxPath(root, n)).filter((e) => !e.delivered).length;
    const banner = pj.banner ? (pj.banner.length > 48 ? pj.banner.slice(0, 47) + "…" : pj.banner) : "-";
    const pr = pj.pluginRoot ? (real(pj.pluginRoot) === mine ? pj.pluginRoot : `${pj.pluginRoot} (NOT this checkout)`) : "-";
    rows.push([
      n,
      claimLabel(root, n),
      pj.session,
      pj.listener || "-",
      banner,
      ago(pj.lastRender),
      pr,
      String(und),
      drift ? String(drift.get(n) ?? 0) : "?",
      pj.lastDelivery ?? "-",
      plugin,
      pj.lavishUrl ?? "-",
      pj.loadError ? `state file problem: ${pj.loadError}` : "-",
    ]);
  }
  if (rows.length === 1) {
    console.log(only ? `no such project '${only}'` : "no projects");
    return;
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows)
    console.log(
      r
        .map((c, i) => c.padEnd(w[i]))
        .join("  ")
        .trimEnd(),
    );
  untaggedWarnings(root, names);
}

/**
 * Live tasks with no project never show on a page. Warn (on stderr) about them while project pages exist.
 */
function untaggedWarnings(root: string, projects: string[]): void {
  let tasks: any[] = [];
  try {
    tasks = JSON.parse(readFileSync(join(root, "state", "fleet.json"), "utf8"))?.tasks ?? [];
  } catch {
    return;
  }
  if (!projects.length) return;
  const rest = tasks.filter((t) => t && !t.project && t.state !== "done" && t.state !== "failed").map((t) => t.id);
  if (rest.length)
    console.error(
      `warning: ${rest.length} live task${rest.length === 1 ? "" : "s"} ha${rest.length === 1 ? "s" : "ve"} no project while project pages exist (${rest.join(", ")}): they are invisible on every page; set project=<slug> if they belong on one`,
    );
}

function loadErrors(root: string): string[] {
  const base = join(root, "state", "projects");
  return (existsSync(base) ? readdirSync(base) : [])
    .filter((n) => existsSync(join(base, n, "project.json")))
    .map((n) => [n, readPageJson(pageJsonPath(root, n)).loadError] as const)
    .filter(([, e]) => !!e)
    .map(([n, e]) => `${n}: ${e}`);
}

const [cmd, root, ...rest] = process.argv.slice(2);
if (!cmd || !root)
  die(
    "usage: page-tool.ts <scaffold|page-path|session|answered|delivered-ids|choices|note|status|stop|section-set|configure|marks-set|claim|claimed|stalled|load-errors|lavish-cfg> <root> ...",
  );

switch (cmd) {
  case "scaffold": {
    const project = slug(rest.shift());
    scaffold(root, project, rest);
    break;
  }
  case "page-path":
    console.log(pagePath(root, slug(rest[0])));
    break;
  case "session": {
    const project = slug(rest[0]);
    const url = rest[1];
    if (!url) die("session needs a url");
    // listener "pending": the plugin must say "ok" again for this open (bin/page start waits for it)
    patchPageJson(pageJsonPath(root, project), { lavishUrl: url, session: "open", listener: "pending", listenerDetail: null });
    break;
  }
  case "answered": {
    const project = slug(rest[0]);
    const only = rest[1] ? new Set(rest[1].split(",").filter(Boolean)) : null; // a reply answers what was there when it started
    console.log(
      updateInbox(inboxPath(root, project), (e) => {
        if (e.delivered && !e.answered && (!only || only.has(e.id))) e.answered = true;
      }),
    );
    break;
  }
  case "delivered-ids": {
    const project = slug(rest[0]);
    const tasks = rest[1] ? rest[1].split(",").filter(Boolean) : null;
    const taskOf = (t: string) => /^t-([^#]+)/.exec(t)?.[1] ?? "";
    const hit = readInbox(inboxPath(root, project)).filter((e) => e.delivered && !e.answered && (!tasks || tasks.includes(taskOf(e.target))));
    // without --task a reply answers every delivered comment: say which tasks that touches, so one reply cannot clear comments unseen
    const touched = [...new Set(hit.map((e) => taskOf(e.target) || "(page)"))];
    if (!tasks && touched.length > 1)
      console.error(
        `page: note: this reply answers delivered comments on ${touched.length} targets (${touched.join(", ")}); pass --task <id> to answer only some`,
      );
    console.log(hit.map((e) => e.id).join(","));
    break;
  }
  case "choices": {
    const project = slug(rest[0]);
    const only = rest[1] ? new Set(rest[1].split(",").filter(Boolean)) : null;
    for (const e of readInbox(inboxPath(root, project))) {
      const a = askIdOf(e.choice?.ask);
      if (e.choice && a && e.delivered && !e.answered && !e.stale && (!only || only.has(e.id))) console.log(`${e.choice.task} ${a} ${e.id}`);
    }
    break;
  }
  case "note": {
    const project = slug(rest[0]);
    const section = rest[1];
    const text = rest[2];
    if (!section || !/^[\w-]+$/.test(section)) die(`bad section name '${section ?? ""}'`);
    if (!text) die("note needs text");
    const f = join(projectDir(root, project), "sections", `${section}.md`);
    mkdirSync(join(projectDir(root, project), "sections"), { recursive: true });
    // the first real note replaces the scaffold's placeholder line instead of sitting under it
    const before = existsSync(f) ? readFileSync(f, "utf8") : "";
    const kept = before
      .split("\n")
      .filter((l) => !Object.values(SECTIONS).includes(l.trim()))
      .join("\n")
      .replace(/^\n+/, "");
    const line = `- ${stamp()} ${text.replace(/\s*\n\s*/g, " ")}\n`;
    writeAtomic(f, (kept && !kept.endsWith("\n") ? kept + "\n" : kept) + line);
    break;
  }
  case "status":
    await status(root, rest[0]);
    break;
  case "stop": {
    const project = slug(rest[0]);
    if (!existsSync(join(projectDir(root, project), "project.json"))) die(`no such project '${project}'`);
    const was = readPageJson(pageJsonPath(root, project)).session;
    patchPageJson(pageJsonPath(root, project), { session: "stopped", listener: "stopped", listenerDetail: null });
    console.log(was === "stopped" ? `${project} was already stopped` : `stopped ${project} (was ${was})`);
    break;
  }
  case "section-set": {
    const project = slug(rest.shift());
    const name = rest.shift();
    if (!name || !/^[\w-]+$/.test(name)) die(`bad section name '${name ?? ""}'`);
    const html = takeFlag(rest, "--html-file");
    const md = takeFlag(rest, "--md-file");
    if ((html === undefined) === (md === undefined)) die("section-set needs exactly one of --html-file / --md-file");
    const dir = join(projectDir(root, project), "sections");
    if (!existsSync(join(projectDir(root, project), "project.json"))) die(`no such project '${project}'`);
    mkdirSync(dir, { recursive: true });
    const ext = html !== undefined ? "html" : "md";
    const body = readFileSync((html ?? md) as string, "utf8");
    const f = join(dir, `${name}.${ext}`);
    let changed = false;
    if (!existsSync(f) || readFileSync(f, "utf8") !== body) {
      writeAtomic(f, body);
      changed = true;
    }
    // a scaffold placeholder next to a real .html would only confuse (the .html wins, but a reader would not know)
    const other = join(dir, `${name}.${ext === "html" ? "md" : "html"}`);
    if (ext === "html" && existsSync(other) && readFileSync(other, "utf8").trim() === (SECTIONS[name] ?? "\0")) {
      unlinkSync(other);
      changed = true;
    }
    console.log(changed ? "written" : "unchanged");
    break;
  }
  case "configure": {
    const project = slug(rest[0]);
    const f = join(projectDir(root, project), "project.json");
    if (!existsSync(f)) die(`no such project '${project}'`);
    let patch: any;
    try {
      patch = JSON.parse(rest[1] ?? "");
    } catch {
      die("configure needs a JSON object");
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) die("configure needs a JSON object");
    let cfg: any;
    try {
      cfg = JSON.parse(readFileSync(f, "utf8"));
    } catch {
      die(`${f}: invalid JSON`);
    }
    const next = { ...cfg, ...patch };
    if (JSON.stringify(next) === JSON.stringify(cfg)) {
      console.log("unchanged");
      break;
    }
    writeAtomic(f, JSON.stringify(next, null, 2) + "\n");
    console.log("written");
    break;
  }
  case "marks-set": {
    const project = slug(rest[0]);
    if (!existsSync(join(projectDir(root, project), "project.json"))) die(`no such project '${project}'`);
    let raw: unknown;
    try {
      raw = JSON.parse(rest[1] ?? "");
    } catch {
      die("marks-set needs a JSON object");
    }
    updateUi(root, project, cleanUi(raw));
    console.log("written");
    break;
  }
  case "stalled": {
    const secs = Number(rest[0]);
    const base = join(root, "state", "projects");
    const late = (existsSync(base) ? readdirSync(base) : []).filter((n) => {
      if (!existsSync(join(base, n, "project.json"))) return false;
      const pj = readPageJson(pageJsonPath(root, n));
      if (pj.loadError) return false; // unreadable state is not a stall: reloading the plugin would change nothing
      const t = Date.parse(pj.lastRender ?? "");
      return pj.session === "open" && !isNaN(t) && Date.now() - t > secs * 1000;
    });
    console.log(late.join(" "));
    break;
  }
  case "load-errors":
    for (const l of loadErrors(root)) console.log(l);
    break;
  case "claim": {
    const agentId = rest[0];
    if (!agentId) die("claim needs an agent id");
    const body = JSON.stringify({ agentId, claimedAt: new Date().toISOString() }, null, 2) + "\n";
    if (rest[1]) {
      const project = slug(rest[1]);
      writeAtomic(join(projectDir(root, project), "claim.json"), body);
    } else {
      writeAtomic(join(root, "state", "firstmate.json"), body);
    }
    break;
  }
  case "claimed": {
    const id = (rest[0] ? projectClaimedId(root, rest[0]) : null) ?? claimedId(root);
    if (id) console.log(id);
    break;
  }
  case "lavish-cfg": {
    // The plugin's effective Lavish config (page.json of this project, else of any project): shell lines for eval
    const base = join(root, "state", "projects");
    const order = [rest[0], ...(existsSync(base) ? readdirSync(base) : [])].filter((n): n is string => !!n);
    for (const n of order) {
      const f = pageJsonPath(root, n);
      if (!existsSync(f)) continue;
      const pj = readPageJson(f);
      if (!("lavishPort" in pj) && !("lavishStateDir" in pj)) continue;
      const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
      console.log(pj.lavishPort ? `export LAVISH_AXI_PORT=${q(String(pj.lavishPort))}` : "unset LAVISH_AXI_PORT");
      console.log(pj.lavishStateDir ? `export LAVISH_AXI_STATE_DIR=${q(String(pj.lavishStateDir))}` : "unset LAVISH_AXI_STATE_DIR");
      break;
    }
    break;
  }
  default:
    die(`unknown command '${cmd}'`);
}
