// What the deck writes ahead of each browser script: a `var <NAME> = {...};` line of data, never spliced into code
// (render.ts for the page, notify.ts for the opt-in tab and the page's notify button).
/** the page script: the project's name and the feed's address (null: the page has no live feed) */
declare const FD_PAGE_CFG: { project: string; feed: { base: string; key: string } | null };
/** the page's "Notify me" button: the address of the opt-in tab */
declare const FD_NOTIFY_CFG: { url: string };
/** the opt-in tab: the push public key */
declare const FD_TAB_CFG: { key: string };

/** What the page, navigator and Lavish put on the window (the scripts talk to each other through these). */
interface Window {
  /** a per-page preference: read with one argument, written with two */
  __fdPref?: (key: string, value?: unknown) => any;
  __fdPrefKeys?: (prefix: string) => string[];
  __fdFocus?: () => void;
  __fdOpen?: (...args: any[]) => any;
  __fdFeed?: any;
  /** the navigator: rebuild from the template the page script drew */
  __tn?: (html?: string) => void;
  /** Lavish's own object in the page's frame */
  lavish?: any;
  /** the vendored idiomorph, defined by the script ahead of the page script */
  Idiomorph: { morph(from: any, to: any, opts?: any): any };
}
