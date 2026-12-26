// mini-broker.js - a small in-process MQTT 3.1.1 broker for the tests of the MQTT upload: plain TCP (the Python board
// simulation uses the real _umqtt over a socket) and WebSocket (the editor's client), one shared set of sessions.
// Supports CONNECT (optional user / password check, will with retain), SUBSCRIBE with + and #, PUBLISH QoS 0 with
// retained messages, PINGREQ, DISCONNECT, abrupt loss (will). Fault injection: `filter(topic, payload, from)` returns the
// list of payloads that are really delivered ([] = drop, [p, p] = duplicate, [mangled] = corrupt). No dependencies.
"use strict";
const net = require("net");
const crypto = require("crypto");

/** MQTT topic filter match with + and #. */
function matches(filter, topic) {
    const f = filter.split("/"), t = topic.split("/");
    for (let i = 0; i < f.length; i++) {
        if (f[i] === "#") return true;
        if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
    }
    return f.length === t.length;
}

const varint = n => { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
const str = s => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };

/** One client session. `write(buf)` sends raw MQTT bytes (framed for WebSocket by the transport wrapper). */
class Session {
    constructor(broker, write, end) {
        this.broker = broker; this.write = write; this.end = end;
        this.buf = Buffer.alloc(0); this.subs = []; this.will = null; this.id = ""; this.alive = true;
    }
    feed(data) {
        this.buf = Buffer.concat([this.buf, data]);
        for (;;) {
            if (this.buf.length < 2) return;
            let n = 0, mul = 1, i = 1;
            for (;;) {
                if (i >= this.buf.length) return;
                const b = this.buf[i++]; n += (b & 127) * mul; mul *= 128;
                if (!(b & 128)) break;
            }
            if (this.buf.length < i + n) return;
            const head = this.buf[0], body = this.buf.subarray(i, i + n);
            this.buf = this.buf.subarray(i + n);
            this.packet(head, Buffer.from(body));
        }
    }
    packet(head, body) {
        const kind = head & 0xF0;
        if (kind === 0x10) this.connect(body);
        else if (kind === 0x80) {
            const pid = body.subarray(0, 2); let pos = 2; const granted = [];
            while (pos < body.length) {
                const n = body.readUInt16BE(pos); const f = body.toString("utf8", pos + 2, pos + 2 + n); pos += 3 + n;
                if (this.broker.denySubscribe && this.broker.denySubscribe(f)) { granted.push(0x80); continue; }
                this.subs.push(f); granted.push(0);
                for (const [t, p] of this.broker.retained) if (matches(f, t)) this.deliver(t, p, true);
            }
            this.write(Buffer.concat([Buffer.from([0x90]), varint(2 + granted.length), pid, Buffer.from(granted)]));
        } else if (kind === 0x30) {
            const n = body.readUInt16BE(0);
            this.broker.publish(this.id, body.toString("utf8", 2, 2 + n), body.subarray(2 + n), !!(head & 1));
        } else if (kind === 0xC0) this.write(Buffer.from([0xD0, 0]));
        else if (kind === 0xE0) { this.will = null; this.end(); }
    }
    connect(body) {
        let pos = 2 + body.readUInt16BE(0) + 1;
        const flags = body[pos]; pos += 3;
        const take = () => { const n = body.readUInt16BE(pos); const v = body.subarray(pos + 2, pos + 2 + n); pos += 2 + n; return Buffer.from(v); };
        this.id = take().toString();
        if (flags & 4) { const t = take().toString(); this.will = { topic: t, payload: take(), retain: !!(flags & 0x20) }; }
        const user = flags & 0x80 ? take().toString() : null;
        const pass = flags & 0x40 ? take().toString() : null;
        const users = this.broker.users;
        if (users && (user === null || users[user] !== pass)) { this.write(Buffer.from([0x20, 2, 0, 5])); return; }
        this.write(Buffer.from([0x20, 2, 0, 0]));
        this.broker.sessions.add(this);
    }
    deliver(topic, payload, retain) {
        const body = Buffer.concat([str(topic), payload]);
        this.write(Buffer.concat([Buffer.from([0x30 | (retain ? 1 : 0)]), varint(body.length), body]));
    }
    lost() {
        if (!this.alive) return;
        this.alive = false;
        this.broker.sessions.delete(this);
        if (this.will) { const w = this.will; this.will = null; this.broker.publish(this.id, w.topic, w.payload, w.retain); }
    }
}

/** The broker: `start()` opens a TCP and a WebSocket port. */
class MiniBroker {
    constructor(opts = {}) {
        this.users = opts.users || null;
        this.sessions = new Set(); this.retained = new Map(); this.log = [];
        this.filter = null; this.denySubscribe = null; this.tcp = null; this.ws = null; this.sockets = new Set();
    }
    async start() {
        this.tcp = net.createServer(s => this.accept(s, false));
        this.ws = net.createServer(s => this.accept(s, true));
        await Promise.all([this.tcp, this.ws].map(srv => new Promise(r => srv.listen(0, "127.0.0.1", r))));
        this.tcpPort = this.tcp.address().port;
        this.wsPort = this.ws.address().port;
        return this;
    }
    accept(sock, websocket) {
        this.sockets.add(sock);
        sock.on("close", () => this.sockets.delete(sock));
        sock.on("error", () => { });
        let session;
        if (!websocket) {
            session = new Session(this, b => sock.writable && sock.write(b), () => sock.end());
            sock.on("data", d => session.feed(d));
        } else {
            let upgraded = false, pending = Buffer.alloc(0);
            session = new Session(this, b => sock.writable && sock.write(wsFrame(b)), () => sock.end());
            sock.on("data", d => {
                if (!upgraded) {
                    pending = Buffer.concat([pending, d]);
                    const end = pending.indexOf("\r\n\r\n");
                    if (end < 0) return;
                    const key = /Sec-WebSocket-Key: (.+)\r\n/i.exec(pending.toString("latin1", 0, end))[1].trim();
                    const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
                    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
                    upgraded = true;
                    d = pending.subarray(end + 4);
                    pending = Buffer.alloc(0);
                    if (!d.length) return;
                }
                pending = Buffer.concat([pending, d]);
                for (;;) {
                    const f = wsParse(pending);
                    if (!f) break;
                    pending = pending.subarray(f.used);
                    if (f.opcode === 8) { sock.end(); return; }
                    if (f.opcode === 2 || f.opcode === 0) session.feed(f.payload);
                }
            });
        }
        sock.on("close", () => session.lost());
    }
    /** Routes a message (fault filter first), keeps retained ones. */
    publish(from, topic, payload, retain) {
        this.log.push({ from, topic, payload: Buffer.from(payload), retain });
        if (retain) { if (payload.length) this.retained.set(topic, Buffer.from(payload)); else this.retained.delete(topic); }
        const list = this.filter ? this.filter(topic, Buffer.from(payload), from) : [payload];
        for (const p of list) for (const s of this.sessions) if (s.subs.some(f => matches(f, topic))) s.deliver(topic, p, false);
    }
    /** The broker "restarts": every connection is cut (wills are published as on a lost connection). */
    kick() { for (const s of [...this.sockets]) s.destroy(); }
    async stop() {
        this.kick();
        await Promise.all([this.tcp, this.ws].map(srv => new Promise(r => srv.close(r))));
    }
}

/** An unmasked server -> client WebSocket binary frame. */
function wsFrame(data) {
    const n = data.length;
    const head = n < 126 ? Buffer.from([0x82, n]) : n < 65536 ? Buffer.from([0x82, 126, n >> 8, n & 255]) : Buffer.from([0x82, 127, 0, 0, 0, 0, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
    return Buffer.concat([head, data]);
}

/** Parses one masked client -> server frame from the buffer, or null when incomplete. */
function wsParse(b) {
    if (b.length < 2) return null;
    let len = b[1] & 127, pos = 2;
    if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); pos = 4; }
    else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); pos = 10; }
    const masked = !!(b[1] & 128);
    if (b.length < pos + (masked ? 4 : 0) + len) return null;
    const mask = masked ? b.subarray(pos, pos + 4) : null;
    if (masked) pos += 4;
    const payload = Buffer.from(b.subarray(pos, pos + len));
    if (mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
    return { opcode: b[0] & 15, payload, used: pos + len };
}

module.exports = { MiniBroker, matches };
