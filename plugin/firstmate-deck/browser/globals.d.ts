// What the deck writes ahead of each browser script: a `var <NAME> = {...};` line of data, never spliced into code
// (render.ts for the page, notify.ts for the opt-in tab and the page's notify button).
/** the page script: the project's name and the feed's address (null: the page has no live feed) */
declare const FD_PAGE_CFG: { project: string; feed: { base: string; key: string } | null };
/** the page's "Notify me" button: the address of the opt-in tab */
declare const FD_NOTIFY_CFG: { url: string };
/** the opt-in tab: the push public key */
declare const FD_TAB_CFG: { key: string };
