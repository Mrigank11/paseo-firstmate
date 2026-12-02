// "Notify me": a task entering Needs you is pushed to the captain's subscribed browser once. Real: the deck and its web server.
// Faked, because it is outside: the push service (a recording fetch). The encryption is checked against the RFC's own example.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encryptPush } from "../server/push.ts";
import { rig, until } from "./harness.ts";

const unb64 = (s: string) => Buffer.from(s, "base64url");

test("the push body is encrypted exactly as the standard's own example (RFC 8291, appendix A)", () => {
  const body = encryptPush(Buffer.from("When I grow up, I want to be a watermelon"),
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    { salt: unb64("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: unb64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
  assert.equal(body.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a task that starts waiting on the captain is pushed once to a subscribed browser; looking again or changing other things pushes nothing", async () => {
  const sent: string[] = [];
  const pushFetch = (async (url: string) => { sent.push(url); return new Response(null, { status: 201 }); }) as typeof fetch;
  const quiet = { id: "pick", intent: "x", title: "Pick a queue library", state: "queued", project: "demo" };
  const asking = { ...quiet, state: "active", asks: [{ id: "a1", text: "BullMQ or pg-boss?", since: "2026-11-28T10:00:00Z", options: ["BullMQ", "pg-boss"] }] };
  const clock = { now: 1_000_000 };
  // a deck with push set up, on files of its own
  const pushDir = join(tmpdir(), "e2e-push-" + randomBytes(4).toString("hex"));
  const p = await rig([quiet], { deck: { pushDir, pushFetch, pushNow: () => clock.now, pushRetryMs: [20, 40] }, files: { "state/projects/demo/page.json": JSON.stringify({ lavishUrl: "http://127.0.0.1:1/session/abc", session: "unknown" }) } });
  const key = () => /_push\/#k=([0-9a-f]+)/.exec(readFileSync(p.pageFile, "utf8"))![1];
  await until(() => /_push\/#k=/.test(readFileSync(p.pageFile, "utf8")), "the page offers Notify me");
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const endpoint = `https://updates.push.services.mozilla.com/wpush/v2/${randomBytes(12).toString("base64url")}`;
  const res = await fetch(`http://127.0.0.1:${p.port}/_push/subscribe`, { method: "POST", body: JSON.stringify({ k: key(), sub: { endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } } }) });
  assert.equal(res.status, 204);
  const look = async (tasks: object[]) => { clock.now += 5000; p.rewrite(tasks as never); await p.deck.render("demo"); await p.deck.pushIdle(); };
  await look([quiet]); // the deck looks once with the browser subscribed: nothing is waiting yet
  assert.equal(sent.length, 0);
  await look([asking]);
  await until(() => sent.length === 1, "the browser is notified");
  assert.equal(sent[0], endpoint);
  await look([{ ...asking, title: "Pick a queue library (renamed)" }]);
  assert.equal(sent.length, 1, "once");
  p.stop();
});
