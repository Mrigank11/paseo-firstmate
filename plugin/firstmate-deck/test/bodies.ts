// The task list as the page draws it from the deck's data, as text: what the server's tests read. By default every task is
// held with its body arrived, so all of a card's content is there; `held: false` draws the list as a fresh tab shows it,
// and `body: false` a task that is held and still waiting. The navigator's list and the banner follow.
import { draw } from "../server/card-script.ts";
import type { Rendered } from "../server/render.ts";
import type { ProjectView } from "../server/view.ts";

export const drawnView = (v: ProjectView, o: { held?: boolean; body?: boolean; S?: Record<string, unknown>; R?: Record<string, string> } = {}): string => {
  const S = o.S ?? {},
    held = o.held ?? true;
  const list = draw.fdListHtml(v, { S, R: o.R, card: (id) => ({ S, held, body: held && (o.body ?? true) ? (v.bodies[id] ?? null) : null }) });
  const css = [
    ...new Set(
      Object.values(v.bodies)
        .map((b) => b.css)
        .filter(Boolean),
    ),
  ];
  return `${list}${held && css.length ? `\n<style data-cv-snap>\n${css.join("\n")}\n</style>` : ""}\n<div hidden data-tn>${draw.fdNavHtml(v)}</div>`;
};
export const drawn = (r: Rendered, o: Parameters<typeof drawnView>[1] = {}): string => drawnView(r.view, o);
