// Invisible anchor ids inside task cards, so a Lavish comment can always be traced to its task.
//
// Lavish records a comment's position as a CSS selector built from the clicked element upward: at most 5 elements, and it
// stops early at the first element that has an id. A crew canvas sits more than 5 levels below the card's own id, so a
// comment on it used to carry no task at all. This stamps an id on any element that would otherwise be the 4th below
// the nearest id (`k_<owning anchor id>_<child index path from that anchor>`), so the walk always ends at an id that
// names its owner. The ids are derived from position, never from a counter, so a re-render gives the same ids and the
// morph leaves the nodes alone. Elements that already have an id keep it. `extractTarget` (target.ts) reads the stamps.
// The page script runs `anchorIds`; the server only needs the patterns (server/anchors.ts).

/** The owners an anchor can name: the same ids `extractTarget` understands (task card, steps, ask block, ask context). */
export const OWNER_ID = /^(?:t|s|a|x)-[A-Za-z0-9]/;
/** Lavish's walk stops at an id or after 5 elements, itself included: a stamp every 4th level keeps one within reach. */
export const STAMP_EVERY = 4;

/** Any DOM-like node: the tests walk a plain-object tree. */
export type AnchorNode = { children?: ArrayLike<AnchorNode>; tagName?: string; id?: string; setAttribute(name: string, value: string): void };

/** Stamps ids on `root`'s descendants. */
export function anchorIds(root: AnchorNode): void {
  // foreign = n carries an id that is not an owner id (the deck's own cvd-<agent>, the canvas's cv-... ids): Lavish's walk
  // would stop there and learn nothing, so each child of such an element gets a stamp of its own
  function walk(n: AnchorNode, owner: string | null, path: number[], d: number, foreign: boolean): void {
    const kids = n.children;
    for (let i = 0; kids && i < kids.length; i++) {
      const c = kids[i];
      let own = owner;
      let p = path.concat(i);
      let dd = d + 1;
      let fo = false;
      if (c.tagName === "SCRIPT" || c.tagName === "STYLE") continue;
      // a stamp from an earlier run counts as the one this run would place there, so running twice changes nothing
      if (c.id && c.id.indexOf("k_") === 0) dd = 0;
      else if (c.id) {
        dd = 0;
        if (OWNER_ID.test(c.id)) {
          own = c.id;
          p = [];
        } else fo = true;
      } else if (owner && (dd >= STAMP_EVERY || foreign)) {
        c.setAttribute("id", "k_" + owner + "_" + p.join("-"));
        dd = 0;
      }
      walk(c, own, p, dd, fo);
    }
  }
  walk(root, null, [], 0, false);
}
