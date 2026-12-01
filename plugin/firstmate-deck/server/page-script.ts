// The page's inline script is browser/page.ts, built into generated/assets.ts. This adds the two values it needs (the project and
// the live feed's address) as a line of data ahead of it; nothing is spliced into the code.
import { PAGE_JS } from "./generated/assets.ts";

export type FeedAt = { base: string; key: string };

const j = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

export function pageScript(project: string, feed?: FeedAt): string {
  return `var FD_PAGE_CFG = ${j({ project, feed: feed ?? null })};\n${PAGE_JS}`;
}
