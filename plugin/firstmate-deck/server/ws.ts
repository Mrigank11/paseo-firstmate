// A small websocket server end (RFC 6455) with per-message compression (RFC 7692), for the deck's push: text messages
// only, no dependency. Each message is compressed on its own (no context takeover, both ways), so nothing is held per
// tab. Anything off the protocol, or too big, drops that one socket.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { constants, deflateRawSync, inflateRawSync } from "node:zlib";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const TAIL = Buffer.from([0, 0, 0xff, 0xff]);
/** The largest message a tab may send (it sends task ids and read marks). */
const MAX_IN = 1 << 20;
/** Messages smaller than this travel as they are. */
const SMALL = 200;

const Op = { More: 0, Text: 1, Close: 8, Ping: 9, Pong: 10 } as const;

function frame(op: number, payload: Buffer, compressed = false): Buffer {
  const n = payload.length;
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = 0x80 | (compressed ? 0x40 : 0) | op;
  if (n < 126) head[1] = n;
  else if (n < 65536) {
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, payload]);
}

export class WebSock {
  onText: (text: string) => void = () => {};
  onDrain: () => void = () => {};
  onClose: () => void = () => {};
  /** When anything (a message, a pong) last arrived. */
  heard = Date.now();
  private buf: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private size = 0;
  private packed = false;
  private done = false;
  private socket: Duplex;
  private deflate: boolean;

  constructor(socket: Duplex, deflate: boolean) {
    this.socket = socket;
    this.deflate = deflate;
    socket.on("data", (c: Buffer) => this.read(c));
    socket.on("drain", () => this.onDrain());
    socket.on("error", () => this.drop());
    socket.on("end", () => this.drop());
    socket.on("close", () => this.drop());
  }

  /** Bytes written but still waiting to leave. */
  get pending(): number {
    return this.socket.writableLength;
  }

  send(text: string): void {
    if (this.done) return;
    const raw = Buffer.from(text, "utf8");
    if (!this.deflate || raw.length < SMALL) return void this.socket.write(frame(Op.Text, raw));
    const z = deflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH });
    this.socket.write(frame(Op.Text, z.subarray(0, z.length - TAIL.length), true));
  }

  ping(): void {
    if (!this.done) this.socket.write(frame(Op.Ping, Buffer.alloc(0)));
  }

  drop(): void {
    if (this.done) return;
    this.done = true;
    this.socket.destroy();
    this.onClose();
  }

  /** Take bytes off the wire: complete frames are handled, the rest waits. */
  read(chunk: Buffer): void {
    if (this.done) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    try {
      while (!this.done && this.buf.length >= 2) {
        const b0 = this.buf[0],
          b1 = this.buf[1];
        const fin = !!(b0 & 0x80),
          rsv1 = !!(b0 & 0x40),
          op = b0 & 0x0f;
        if (b0 & 0x30 || !(b1 & 0x80)) return this.drop();
        let n = b1 & 0x7f,
          at = 2;
        if (n === 126) {
          if (this.buf.length < 4) return;
          n = this.buf.readUInt16BE(2);
          at = 4;
        } else if (n === 127) {
          if (this.buf.length < 10) return;
          n = Number(this.buf.readBigUInt64BE(2));
          at = 10;
        }
        if (n > MAX_IN || this.size + n > MAX_IN) return this.drop();
        if (this.buf.length < at + 4 + n) return;
        const mask = this.buf.subarray(at, at + 4);
        const data = Buffer.from(this.buf.subarray(at + 4, at + 4 + n));
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        this.buf = this.buf.subarray(at + 4 + n);
        this.heard = Date.now();
        if (op >= 8) {
          if (!fin || rsv1 || n > 125) return this.drop();
          if (op === Op.Ping) this.socket.write(frame(Op.Pong, data));
          else if (op === Op.Close) {
            this.socket.write(frame(Op.Close, data.subarray(0, 2)));
            return this.drop();
          } else if (op !== Op.Pong) return this.drop();
          continue;
        }
        const first = this.parts.length === 0;
        if (first ? op !== Op.Text : op !== Op.More) return this.drop();
        if (rsv1 && (!first || !this.deflate)) return this.drop();
        if (first) this.packed = rsv1;
        this.parts.push(data);
        this.size += n;
        if (!fin) continue;
        let whole = Buffer.concat(this.parts);
        this.parts = [];
        this.size = 0;
        if (this.packed) whole = inflateRawSync(Buffer.concat([whole, TAIL]), { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: MAX_IN });
        this.onText(whole.toString("utf8"));
      }
    } catch {
      this.drop();
    }
  }
}

/** Answer an upgrade request that is already allowed. Null (and the socket closed) when it is not a websocket handshake. */
export function acceptSocket(req: IncomingMessage, socket: Duplex, head: Buffer): WebSock | null {
  const key = req.headers["sec-websocket-key"];
  if (String(req.headers.upgrade).toLowerCase() !== "websocket" || !key || req.headers["sec-websocket-version"] !== "13") {
    refuse(socket, 400);
    return null;
  }
  const deflate = String(req.headers["sec-websocket-extensions"] ?? "")
    .split(",")
    .some((e) => e.split(";")[0].trim() === "permessage-deflate");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${createHash("sha1")
        .update(key + GUID)
        .digest("base64")}`,
      ...(deflate ? ["Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover"] : []),
      "",
      "",
    ].join("\r\n"),
  );
  const ws = new WebSock(socket, deflate);
  if (head.length) queueMicrotask(() => ws.read(head));
  return ws;
}

export function refuse(socket: Duplex, code: number): void {
  socket.on("error", () => {});
  socket.end(`HTTP/1.1 ${code} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
