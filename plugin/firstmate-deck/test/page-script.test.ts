// The page's style rules the captain relies on (the page script's behaviour is checked in a real browser: flicker.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CSS } from "../server/style.ts";

test("accessibility: 44 px touch targets, a pressed style at full contrast, parked grey >= 4.5:1", () => {
  assert.match(CSS, /button\.opt\{[^}]*min-height:44px/);
  assert.match(CSS, /button\.opt\[aria-pressed=true\]\{opacity:1;/);
  assert.ok(!/button\.opt\.on:disabled\{opacity:\.5/.test(CSS));
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const park = /--park:(#[0-9a-f]{6})/.exec(CSS)![1];
  for (const bg of ["#f7f6f2", "#f1efe8", "#ffffff"]) assert.ok(ratio(park, bg) >= 4.5, `${park} on ${bg} = ${ratio(park, bg).toFixed(2)}`);
  assert.ok(ratio("#ffffff", "#b4410c") >= 4.5, "the pressed option: white on the accent");
});
