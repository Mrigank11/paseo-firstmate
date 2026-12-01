// The card drawer lives in shared/card.ts: the page script bundles it (browser/page.ts) and the server imports it directly to
// draw the inside of a finished card, so there is one description of a card.
import * as card from "../shared/card.ts";

export type { DrawState, Model } from "../shared/card.ts";
/** The same functions, for the server and the tests. */
export const draw = card;
export type Draw = typeof card;
