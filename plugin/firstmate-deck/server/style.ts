import { PAGE_CSS } from "./generated/assets.ts";

// The page stylesheet is browser/style.css (built into generated/assets.ts); this applies the text-size knob to it.
export const CSS = scaleText(PAGE_CSS);

/**
 * The one text-size knob. Every px font size in the page and in the canvases embedded in it is rewritten to
 * `calc(Npx * var(--ts))`, so the text grows by --ts while widths, padding and the px media queries stay as they are:
 * the layout at a given window width is the 100% layout, unlike browser zoom, which shrinks the viewport and trips the
 * narrow breakpoints. The Lavish page and canvas CSS both pass through this.
 */
export function scaleText(css: string): string {
  return css
    .replace(/(font-size:\s*)(\d*\.?\d+)px/g, (_, k: string, n: string) => `${k}calc(${n}px*var(--ts,1))`)
    .replace(/(font:\s*(?:[a-z0-9-]+\s+)*?)(\d*\.?\d+)px(?=[\s/;}])/g, (_, k: string, n: string) => `${k}calc(${n}px*var(--ts,1))`);
}
