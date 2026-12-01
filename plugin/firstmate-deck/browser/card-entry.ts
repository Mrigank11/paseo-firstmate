// The card drawer for the page, until the page script imports shared/card.ts directly: the same functions on the window
// under the names the page and navigator scripts call.
import * as card from "../shared/card.ts";
import { RECENT } from "../shared/card-types.ts";

Object.assign(globalThis, { ...card, FD_EMPTY: card.EMPTY, FD_RECENT: RECENT });
