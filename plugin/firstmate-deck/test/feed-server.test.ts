// The push server: a tab with the page's key gets the index, then only what moved, and the insides of the tasks it holds.
// Tested with Node's own WebSocket client against the deck's real web server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { MarksServer, readUi, updateUi } from "../server/marks-server.ts";
import { FeedHub } from "../server/feed-server.ts";
import type { Card, ProjectView } from "../server/view.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const card = (id: string, title: string): Card => ({ id, group: "running", failed: false, title, lite: false });
const view = (n: number, over: Record<string, string> = {}, big = ""): ProjectView => {
  const ids = Array.from({ length: n }, (_, i) => `t${i}`);
  return {
    globals: { banner: null, busy: 0, canvasDown: false, attention: { n: 0, title: "Demo" }, trails: {} },
    groups: [{ k: "running", label: "Running", ids }],
    cards: Object.fromEntries(ids.map((id) => [id, card(id, over[id] ?? id)])),
    bodies: Object.fromEntries(ids.map((id) => [id, { slots: { canvas: (over["b:" + id] ?? "body " + id) + big }, css: "" }])),
    css: "",
  };
};

async function rig() {
  const root = mkdtempSync(join(tmpdir(), "feed-"));
  mkdirSync(join(root, "state", "projects", "demo"), { recursive: true });
  writeFileSync(join(root, "state", "projects", "demo", "project.json"), "{}");
  const hub = new FeedHub({
    key: (p) => (p === "demo" ? "k1" : null),
    marks: (p, inc) => {
      updateUi(root, p, inc);
      hub.publish(p, current, readUi(root, p));
    },
  });
  let current = view(10);
  const publish = (v: ProjectView) => {
    current = v;
    hub.publish("demo", v, readUi(root, "demo"));
  };
  const server = new MarksServer(() => root);
  server.upgrade = (req, socket, head) => hub.upgrade(req, socket, head);
  await server.listen(["127.0.0.1"], 0);
  const port = server.boundPorts()[0];
  const open = async (key = "k1", project = "demo") => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/${project}/feed?k=${key}`);
    const got: any[] = [];
    ws.addEventListener("message", (e) => got.push(JSON.parse(String(e.data))));
    const state = await new Promise<string>((r) => {
      ws.addEventListener("open", () => r("open"));
      ws.addEventListener("error", () => r("error"));
    });
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    const next = async (t: string, ms = 2000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) {
        const i = got.findIndex((m) => m.t === t);
        if (i >= 0) return got.splice(i, 1)[0];
      }
      throw new Error(`no ${t} message; got ${got.map((m) => m.t)}`);
    };
    return { ws, got, send, next, state };
  };
  const hello = (epoch = "", seq = 0, want: string[] = [], have: Record<string, string> = {}) => ({ t: "hello", epoch, seq, want, have });
  return {
    root,
    hub,
    server,
    port,
    publish,
    open,
    hello,
    stop: async () => {
      hub.stop();
      await server.close();
    },
  };
}

test("hello gets the index, then the insides asked for (six at most), compressed", async () => {
  const r = await rig();
  try {
    r.publish(view(10, {}, "x".repeat(300_000)));
    const t = await r.open();
    assert.equal(t.ws.extensions.includes("permessage-deflate"), true, t.ws.extensions);
    t.send(r.hello("", 0, ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"]));
    const snap = await t.next("snap");
    assert.equal(Object.keys(snap.cards).length, 10);
    const bodies = [];
    for (let i = 0; i < 6; i++) bodies.push((await t.next("body")).id);
    assert.deepEqual(bodies, ["t0", "t1", "t2", "t3", "t4", "t5"]);
    await sleep(100);
    assert.equal(t.got.filter((m) => m.t === "body").length, 0, "never more than six");
    t.ws.close();
  } finally {
    await r.stop();
  }
});

test("an update pushes the moved task only, and an inside only to the tab that holds it", async () => {
  const r = await rig();
  try {
    r.publish(view(10));
    const a = await r.open(),
      b = await r.open();
    a.send(r.hello("", 0, ["t1"]));
    b.send(r.hello());
    await a.next("snap");
    await b.next("snap");
    await a.next("body");
    r.publish(view(10, { t2: "Two moved", "b:t1": "new inside", "b:t3": "also new" }));
    for (const tab of [a, b]) assert.deepEqual(Object.keys((await tab.next("delta")).cards), ["t2"]);
    const body = await a.next("body");
    assert.equal(body.slots.canvas, "new inside");
    await sleep(100);
    assert.equal(a.got.filter((m) => m.t === "body").length, 0);
    assert.equal(b.got.filter((m) => m.t === "body").length, 0);
    a.ws.close();
    b.ws.close();
  } finally {
    await r.stop();
  }
});

test("asking for a task later sends its inside; one already held at that hash is not sent again", async () => {
  const r = await rig();
  try {
    r.publish(view(3));
    const t = await r.open();
    t.send(r.hello());
    await t.next("snap");
    t.send({ t: "want", want: ["t2"], have: {} });
    const b = await t.next("body");
    assert.equal(b.id, "t2");
    t.send({ t: "want", want: ["t2", "t0"], have: { t2: b.hash } });
    assert.equal((await t.next("body")).id, "t0");
    await sleep(100);
    assert.equal(t.got.length, 0);
    t.ws.close();
  } finally {
    await r.stop();
  }
});

test("a tab that comes back with its number gets just what it missed; another epoch gets the index again", async () => {
  const r = await rig();
  try {
    r.publish(view(10));
    const a = await r.open();
    a.send(r.hello("", 0, ["t1"]));
    const snap = await a.next("snap"),
      body = await a.next("body");
    a.ws.close();
    await sleep(50);
    for (let i = 0; i < 50; i++) r.publish(view(10, { ["t" + (i % 3)]: "moved " + i }));
    const b = await r.open();
    b.send(r.hello(snap.epoch, snap.seq, ["t1"], { t1: body.hash }));
    const d = await b.next("delta");
    assert.equal(d.from, snap.seq);
    assert.deepEqual(Object.keys(d.cards).sort(), ["t0", "t1", "t2"]);
    await sleep(100);
    assert.equal(b.got.length, 0, "the held inside did not move, so it is not sent");
    const c = await r.open();
    c.send(r.hello("other-epoch", snap.seq));
    await c.next("snap");
    b.ws.close();
    c.ws.close();
  } finally {
    await r.stop();
  }
});

test("a tab that connects before the first publish waits and then gets the index", async () => {
  const r = await rig();
  try {
    const t = await r.open();
    t.send(r.hello("old", 7));
    await sleep(50);
    assert.equal(t.got.length, 0);
    r.publish(view(2));
    await t.next("snap");
    t.ws.close();
  } finally {
    await r.stop();
  }
});

test("read marks sent over the socket are stored and reach the other tab", async () => {
  const r = await rig();
  try {
    r.publish(view(2));
    const a = await r.open(),
      b = await r.open();
    a.send(r.hello());
    b.send(r.hello());
    await a.next("snap");
    await b.next("snap");
    a.send({ t: "marks", o: { "g-done": 1 }, r: { "t-t0": "abcd1234" } });
    assert.deepEqual((await b.next("delta")).ui.r, { "t-t0": "abcd1234" });
    assert.equal(readUi(r.root, "demo").o["g-done"], 1);
    a.ws.close();
    b.ws.close();
  } finally {
    await r.stop();
  }
});

test("a beat goes out while nothing moves", async () => {
  const r = await rig();
  try {
    r.publish(view(2));
    const t = await r.open();
    t.send(r.hello());
    await t.next("snap");
    r.hub.quietMs = 0;
    r.publish(view(2));
    assert.equal((await t.next("beat")).t, "beat");
    t.ws.close();
  } finally {
    await r.stop();
  }
});

test("a wrong key, an unknown project and junk are refused; the server keeps serving", async () => {
  const r = await rig();
  try {
    r.publish(view(2));
    assert.equal((await r.open("nope")).state, "error");
    assert.equal((await r.open("")).state, "error");
    assert.equal((await r.open("k1", "ghost")).state, "error");
    const junk = await r.open();
    junk.ws.send("{ not json");
    await new Promise<void>((res) => {
      junk.ws.addEventListener("close", () => res());
      setTimeout(res, 1000);
    });
    assert.notEqual(junk.ws.readyState, WebSocket.OPEN);
    // raw bytes that are not websocket frames
    await new Promise<void>((res) => {
      const s = connect(r.port, "127.0.0.1", () =>
        s.end(
          "GET /demo/feed?k=k1 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n\xff\xff\xff\xff\xff\xff",
        ),
      );
      s.on("error", () => res());
      s.on("close", () => res());
      s.on("data", () => {});
    });
    const ok = await r.open();
    ok.send(r.hello());
    await ok.next("snap");
    const res = await fetch(`http://127.0.0.1:${r.port}/demo/state`);
    assert.equal(res.status, 200);
    ok.ws.close();
  } finally {
    await r.stop();
  }
});
