// A slow link for the page gate and the demo: a TCP forwarder in front of the scratch Lavish and the scratch deck server that
// limits bandwidth, adds latency and counts every byte on the wire. Unlike Chrome's own network throttling it also slows
// WebSockets, and the byte counts are the same for any build of the page. The profiles copy Chrome DevTools' presets.
//   forwards: PG_FORWARD="127.0.0.2:4531>127.0.0.1:4531,127.0.0.2:4532>127.0.0.1:4532"
//   profile:  the word in PG_LINK_FILE ("normal" | "slow4g" | "3g" | "cut"), read every 200 ms; "cut" is a dead network:
//             every open connection is dropped and new ones are refused
//   counters: PG_STATS_FILE gets {"<listen port>": {"up": n, "down": n}, ...} every 200 ms
//   switch:   PG_CONTROL="host:port" serves a small page with one link per profile, and the demo pages named in
//             PG_DEMO_LINKS="Label=<file holding its URL>,…"
import { createServer, connect, type Socket } from "node:net";
import { createServer as http } from "node:http";
import { readFileSync, writeFileSync, renameSync } from "node:fs";

export type Profile = { name: string; label: string; latencyMs: number; down: number; up: number }; // bytes per second, 0 = unlimited
export const PROFILES: Record<string, Profile> = {
  normal: { name: "normal", label: "Normal link", latencyMs: 0, down: 0, up: 0 },
  slow4g: { name: "slow4g", label: "Slow 4G (1.44 Mbps down, 562 ms)", latencyMs: 562, down: 180_000, up: 84_375 },
  "3g": { name: "3g", label: "3G (400 kbps, 2 s)", latencyMs: 2000, down: 50_000, up: 50_000 },
  cut: { name: "cut", label: "No network", latencyMs: 0, down: 0, up: 0 },
};

const CHUNK = 4096,
  BACKLOG = 64 * 1024;
const forwards = (process.env.PG_FORWARD ?? "")
  .split(",")
  .filter(Boolean)
  .map((f) => {
    const [from, to] = f.split(">").map((a) => {
      const i = a.lastIndexOf(":");
      return { host: a.slice(0, i), port: +a.slice(i + 1) };
    });
    return { from, to };
  });
const linkFile = process.env.PG_LINK_FILE ?? "",
  statsFile = process.env.PG_STATS_FILE ?? "";
const word = () => {
  try {
    return readFileSync(linkFile, "utf8").trim();
  } catch {
    return "normal";
  }
};
let profile = PROFILES[word()] ?? PROFILES.normal;
const stats: Record<string, { up: number; down: number }> = {};
/** When the link is next free, per direction: all connections share it, as they would a real phone link. */
const busy = { up: 0, down: 0 };
/** Drops each open connection; "cut" calls them all. */
const open = new Set<() => void>();

/** Copy `from` into `to` through the link, keeping order and not reading faster than the link drains. */
function pipe(from: Socket, to: Socket, dir: "up" | "down", count: { up: number; down: number }) {
  let queued = 0,
    last = 0,
    ended = false;
  from.on("data", (data: Buffer) => {
    for (let i = 0; i < data.length; i += CHUNK) {
      const piece = data.subarray(i, i + CHUNK);
      const now = Date.now(),
        rate = profile[dir];
      const sent = rate ? Math.max(now, busy[dir]) + (piece.length / rate) * 1000 : now;
      if (rate) busy[dir] = sent;
      const at = (last = Math.max(last, sent + profile.latencyMs / 2));
      queued += piece.length;
      const deliver = () => {
        queued -= piece.length;
        count[dir] += piece.length;
        if (!to.destroyed) to.write(piece);
        if (queued < BACKLOG && from.isPaused()) from.resume();
        if (ended && !queued) to.end();
      };
      if (at <= now) deliver();
      else setTimeout(deliver, at - now);
    }
    if (queued >= BACKLOG) from.pause();
  });
  from.on("end", () => {
    ended = true;
    if (!queued) to.end();
  });
}

if (forwards.length) {
  for (const f of forwards) {
    const count = (stats[String(f.from.port)] ??= { up: 0, down: 0 });
    createServer({ allowHalfOpen: true }, (client) => {
      if (profile.name === "cut") {
        client.on("error", () => {});
        return void client.destroy();
      }
      const server = connect({ host: f.to.host, port: f.to.port, allowHalfOpen: true });
      pipe(client, server, "up", count);
      pipe(server, client, "down", count);
      const drop = () => {
        client.destroy();
        server.destroy();
      };
      client.on("error", drop);
      server.on("error", drop);
      open.add(drop);
      client.on("close", () => {
        open.delete(drop);
        server.destroy();
      });
      server.on("close", () => setTimeout(() => client.destroy(), profile.latencyMs + 2000));
    }).listen(f.from.port, f.from.host, () => console.log(`link ${f.from.host}:${f.from.port} -> ${f.to.host}:${f.to.port}`));
  }
  setInterval(() => {
    const next = PROFILES[word()] ?? PROFILES.normal;
    if (next !== profile) {
      profile = next;
      busy.up = busy.down = 0;
      console.log("link profile", profile.label);
      if (next.name === "cut") for (const drop of [...open]) drop();
    }
    if (statsFile) {
      writeFileSync(statsFile + ".tmp", JSON.stringify(stats));
      renameSync(statsFile + ".tmp", statsFile);
    }
  }, 200);
  const control = process.env.PG_CONTROL;
  if (control) {
    const i = control.lastIndexOf(":");
    http((req, res) => {
      const want = new URL(req.url ?? "/", "http://x").searchParams.get("mode") ?? "";
      if (PROFILES[want]) {
        writeFileSync(linkFile, want);
        res.writeHead(303, { location: "/" });
        return void res.end();
      }
      const cur = PROFILES[word()] ?? PROFILES.normal;
      const links = Object.values(PROFILES)
        .map((p) => `<p><a href="/?mode=${p.name}">${p.name === cur.name ? "● " : "○ "}${p.label}</a></p>`)
        .join("");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      const demos = (process.env.PG_DEMO_LINKS ?? "")
        .split(",")
        .filter(Boolean)
        .map((d) => {
          const [label, file] = d.split("=");
          try {
            return `<p><a href="${readFileSync(file, "utf8").trim()}" target="_blank">${label} ↗</a></p>`;
          } catch {
            return `<p>${label}: not up yet</p>`;
          }
        })
        .join("");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Demo link speed</title><body style="font:18px/1.6 system-ui;padding:16px"><h3>Demo link speed</h3><p>Now: <b>${cur.label}</b>. It applies to the demo page at once.</p>${links}<h3>Pages</h3>${demos}</body>`,
      );
    }).listen(+control.slice(i + 1), control.slice(0, i), () => console.log("link switch on http://" + control));
  }
}
