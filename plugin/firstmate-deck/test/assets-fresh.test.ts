// The browser sources (browser/) are built into server/generated/assets.ts, which is committed. This fails when someone
// edits a source and forgets `npm run build:assets`, so the page never ships code nobody wrote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error the build script is plain JS
import { OUT, renderAssets } from "../scripts/build-assets.mjs";

test("server/generated/assets.ts is what the build makes from browser/ (run `npm run build:assets`)", async () => {
  const built: string = await renderAssets();
  assert.equal(readFileSync(OUT, "utf8"), built);
  assert.equal(await renderAssets(), built, "the build is byte-stable");
});
