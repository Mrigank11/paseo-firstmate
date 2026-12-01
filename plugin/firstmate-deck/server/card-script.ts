// The card drawer lives in shared/card.ts: the page runs the bundled build of it (generated/assets.ts CARD_JS) and the server
// imports it directly to draw the inside of a finished card, so there is one description of a card.
import { CARD_JS } from "./generated/assets.ts";
import * as card from "../shared/card.ts";

export type { DrawState, Model } from "../shared/card.ts";
/** The source the page inlines. */
export const cardScript = (): string => CARD_JS;
/** The same functions, for the server and the tests. */
export const draw = card;
export type Draw = typeof card;
