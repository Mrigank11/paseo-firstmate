// Direct-to-crew page actions: who gets a pick or a comment from the page. Pure rules, no I/O except the switch file.
// Whoever asked gets the answer: a crew's canvas question goes to the crew, a first-mate (registry) ask and a plain comment go
// to the first mate. Shift on a pick flips it; a comment starting @crew / @fm (or crew: / fm:) routes itself. A crew that cannot
// take it (gone, permission pending, host offline) never gets it: it goes to the first mate with the reason.
// All of it is behind `direct: on` in state/decisions.md; without that line the page and the relay behave as before.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Side = "crew" | "fm";
export type Kind = "canvas-pick" | "ask-pick" | "comment" | "page-comment";
export type CrewState = { ok: true } | { ok: false; why: string };
export type Route = { to: Side; alt?: Side; why?: string };

/** `direct: on` (bullet, bold and backticks tolerated). Off when the file, or the line, is missing: the switch starts off. */
export function directSwitchOn(root: string): boolean {
  try {
    const text = readFileSync(join(root, "state", "decisions.md"), "utf8");
    return /^[ \t]*(?:[-*][ \t]+)?[*`_]*direct[*`_]*[ \t]*:[*`_]*[ \t]*(?:on|true|yes)[*`_]*[ \t]*$/im.test(text);
  } catch {
    return false;
  }
}

/** Whether a crew agent can take a message now. `hostOffline` is set for a crew on a host that is away. */
export function crewStateOf(a: { status: string; archived: boolean; pendingPermissions?: number; hostOffline?: unknown } | undefined): CrewState {
  if (!a || a.archived) return { ok: false, why: "crew gone" };
  if (a.hostOffline) return { ok: false, why: "host offline" };
  if (a.status !== "running" && a.status !== "idle" && a.status !== "initializing") return { ok: false, why: "crew gone" };
  if ((a.pendingPermissions ?? 0) > 0) return { ok: false, why: "permission pending" };
  return { ok: true };
}

/** What the page shows on a pick's row: where it goes by default and, when the crew is there, where Shift sends it. */
export function routeFor(kind: Kind, crew: CrewState): Route {
  const def: Side = kind === "canvas-pick" ? "crew" : "fm";
  if (!crew.ok) return { to: "fm", why: crew.why };
  return { to: def, alt: def === "crew" ? "fm" : "crew" };
}

/** The final say, made by the server on the click that arrived (the page's tag is only a preview). */
export function decideRoute(i: { kind: Kind; crew: CrewState; shift?: boolean; prefix?: Side }): { to: Side; why?: string } {
  if (i.kind === "page-comment") return { to: "fm", why: "a page comment has no crew" };
  const r = routeFor(i.kind, i.crew);
  if (!i.crew.ok) return { to: "fm", why: i.crew.why };
  if (i.kind === "comment") return { to: i.prefix ?? "fm" };
  return { to: i.shift ? r.alt! : r.to };
}

/** A leading @crew / @fm, or crew: / fm: (Lavish may keep the @ or not: both work), and the text after it. */
export function parseRoutePrefix(text: string): { to?: Side; text: string } {
  const m = /^\s*(?:@(crew|fm)(?=[\s,:;.-]|$)|(crew|fm):(?=\s|$))[\s,:;.-]*/i.exec(text);
  if (!m) return { text };
  return { to: (m[1] ?? m[2]).toLowerCase() as Side, text: text.slice(m[0].length) };
}

type Said = { text: string; choice?: { task: string; ask: string; option: string; askText?: string } };
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** What the crew is told. The last line is the way back: a comment outside its brief goes to the first mate through the finish gate. */
export function crewMessage(task: string, e: Said, title?: string): string {
  const head = (what: string) => `## Captain ${what} on your card · ${task}${title ? ` · "${oneLine(title).slice(0, 80)}"` : ""}`;
  const back = "If this is outside your brief (new work, a merge, a deploy, spend), do not act on it: end your turn with `BLOCKED: out-of-scope` and quote it, and the first mate takes it from there.";
  if (e.choice) {
    const q = e.choice.askText ? ` for "${oneLine(e.choice.askText).slice(0, 200)}"` : "";
    return [head("pick"), `The captain picked "${oneLine(e.choice.option)}"${q} on the page.`, back].join("\n");
  }
  return [head("comment"), oneLine(e.text) ? `"${oneLine(e.text)}"` : "(image only)", back].join("\n");
}

type FyiEntry = { id?: string; target: string; text: string; choice?: { ask: string; option: string }; route?: string };

/** The block at the top of the first mate's next message for what went straight to the crew. */
export function fyiLines(entries: readonly FyiEntry[]): string[] {
  if (!entries.length) return [];
  return [
    "Already delivered straight to the crew, for your information (nothing to do unless a rule was missed):",
    ...entries.map((e) => {
      const id = e.id ? ` (${e.id})` : "";
      return e.choice ? `- [${e.target}]${id} picked option "${oneLine(e.choice.option)}"` : `- [${e.target}]${id} "${oneLine(e.text)}"`;
    }),
  ];
}
