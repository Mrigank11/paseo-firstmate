// Invisible anchor ids inside task cards, so a Lavish comment can always be traced to its task.
//
// Lavish records a comment's position as a CSS selector built from the clicked element upward: at most 5 elements, and it
// stops early at the first element that has an id. A crew canvas sits more than 5 levels below the card's own id, so a
// comment on it used to carry no task at all. This stamps an id on any element that would otherwise be the 4th below
// the nearest id (`k_<owning anchor id>_<child index path from that anchor>`), so the walk always ends at an id that
// names its owner. The ids are derived from position, never from a counter, so a re-render gives the same ids and the
// morph leaves the nodes alone. Elements that already have an id keep it. `extractTarget` (target.ts) reads the stamps.
// The stamping itself is shared/anchors.ts (the page script runs it); this file is what the server reads from it.

import { OWNER_ID, STAMP_EVERY } from "../shared/anchors.ts";

export { OWNER_ID, STAMP_EVERY };
/** A stamp: `k_<owner>_<index>-<index>-…`. The path is after the last underscore. */
export const STAMP_ID = /^k_(.+)_([0-9]+(?:-[0-9]+)*)$/;
