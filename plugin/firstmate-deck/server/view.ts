// The data the deck sends a page is described in shared/card-types.ts (the card drawer shares it); what stays here is server-only.
export * from "../shared/card-types.ts";

/**
 * An agent-canvas card without what only the clock moves: the timers (a finished job keeps its exit code), the "active /
 * updated / N tool calls since" facts (a waiting lead stays), the running counts in its warnings and the revision number.
 * Two cards that differ only there are the same card, so nothing is sent for them.
 */
export function steadyCard(html: string): string {
  return html
    .replace(/(<span class="el(?: [^"]*)?">)([^<]*)<\/span>/g, (_, open: string, text: string) => {
      const kept = /^(?:exit -?\d+|killed|lost|failed)\b/.exec(text)?.[0];
      return kept ? `${open}${kept}</span>` : "";
    })
    .replace(/<div class="meta l2">(<b[^>]*>[^<]*<\/b>)?(?:<span[^>]*>[^<]*<\/span>)*<\/div>/g, (_, lead?: string) =>
      lead ? `<div class="meta l2">${lead}</div>` : "",
    )
    .replace(/(<div class="flag [a-z]+"><span[^>]*>[^<]*<\/span><span>)([^<]*)/g, (_, open: string, text: string) => open + steadyFlag(text))
    .replace(/ data-rev="\d+"/g, "");
}

/** agent-canvas's flag sentences count minutes and tool calls; the card says the same without the running count. */
export function steadyFlag(text: string): string {
  return text
    .replace(/^May be stale: \d+ tool calls? and \d+ min since the last update\.$/, "May be stale: no canvas update for a while.")
    .replace(/ has been running \d+ min,/, " has been running for a while,")
    .replace(/ \(\d+ tool calls?, \d+s since the last update\)/, "");
}
