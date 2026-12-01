// The task navigator's inline script is browser/nav.ts, built into generated/assets.ts.
import { NAV_JS } from "./generated/assets.ts";

export function navScript(): string {
  return NAV_JS;
}
