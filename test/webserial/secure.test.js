// secure.test.js - the editor side of the secure channel (editor/secure/*.ts) against the golden vectors that
// scripts/gen-secure-vectors.js produces with node's crypto, plus the access code profile.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const C = require("../../built/editor/secure/crypto");
const { ProfileStore, codeStrength, randomCode } = require("../../built/editor/secure/profile");

const V = JSON.parse(fs.readFileSync(path.join(__dirname, "../vectors/secure-vectors.json"), "utf8"));
const master = C.unhex(V.pbkdf2.master);
const cn = C.unhex(V.cn);
const bn = C.unhex(V.bn);

test("PBKDF2 master key equals the vector", async () => {
    assert.equal(C.hex(await C.deriveMaster(V.pbkdf2.code, V.pbkdf2.salt)), V.pbkdf2.master);
});

test("handshake messages: HS1 equals the vector, HS2 / BUSY parse, forged ones do not", async () => {
    assert.equal(C.hex(await C.buildHs1(master, V.bid, cn)), V.hs1);
    const hs2 = await C.parseHandshakeReply(master, V.bid, cn, C.unhex(V.hs2));
    assert.deepEqual([hs2.kind, C.hex(hs2.bn)], ["hs2", V.bn]);
    assert.equal((await C.parseHandshakeReply(master, V.bid, cn, C.unhex(V.busy))).kind, "busy");
    const bad = C.unhex(V.hs2);
    bad[bad.length - 1] ^= 1;
    assert.equal(await C.parseHandshakeReply(master, V.bid, cn, bad), null);
    assert.equal(await C.parseHandshakeReply(new Uint8Array(32), V.bid, cn, C.unhex(V.hs2)), null);       // another access code
    assert.equal(await C.parseHandshakeReply(master, V.bid, new Uint8Array(16), C.unhex(V.hs2)), null);   // answer to another handshake
});

test("data envelopes: seal (host to board) and open (board to host) equal the vectors", async () => {
    const keys = await C.SessionKeys.derive(master, V.bid, cn, bn);
    for (const c of V.data) {
        if (c.dir === "h2b") assert.equal(C.hex(await keys.seal(C.DATA, c.seq, C.unhex(c.plain))), c.envelope, "seal " + c.seq);
        else {
            const r = await keys.open(C.unhex(c.envelope));
            assert.deepEqual([r.type, r.seq, C.hex(r.plain)], [C.DATA, c.seq, c.plain], "open " + c.seq);
        }
    }
    assert.equal(C.hex(await keys.seal(C.BYE, 3, new Uint8Array(0))), V.bye);
});

test("tampered, truncated and wrong-version envelopes do not open", async () => {
    const keys = await C.SessionKeys.derive(master, V.bid, cn, bn);
    const env = C.unhex(V.data[3].envelope);
    for (const i of [0, 1, 3, 10, env.length - 1]) {
        const bad = env.slice();
        bad[i] ^= 1;
        assert.equal(await keys.open(bad), null, "byte " + i);
    }
    assert.equal(await keys.open(env.slice(0, 10)), null);
    assert.equal(await keys.open(new Uint8Array(0)), null);
});

test("beacon tags verify only with the right access code", async () => {
    const body = C.unhex(V.beacon.body);
    assert.equal(C.hex(await C.beaconTag(master, V.bid, body)), V.beacon.tag);
    assert.equal(await C.beaconValid(master, V.bid, body, C.unhex(V.beacon.tag)), true);
    assert.equal(await C.beaconValid(new Uint8Array(32), V.bid, body, C.unhex(V.beacon.tag)), false);
    assert.equal(await C.beaconValid(master, "ffffffffffff", body, C.unhex(V.beacon.tag)), false);
});

function memoryStorage() {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

test("profile: generated codes, own passphrase, pairing string round trip, master key cache", async () => {
    const s = new ProfileStore(memoryStorage());
    assert.equal(s.get(), null);
    assert.equal(await s.master(), null);
    const p = s.generate();
    assert.match(p.code, /^[A-HJ-NP-Z2-9]{16}$/);
    assert.match(p.salt, /^[0-9a-f]{32}$/);
    assert.notEqual(randomCode(), randomCode());
    const m1 = await s.master();
    assert.equal(C.hex(m1), C.hex(await C.deriveMaster(p.code, p.salt)));
    assert.throws(() => s.setPassphrase("short"), /at least 8/);
    const pair = s.exportPairing();
    assert.match(pair, /^espb1:[0-9a-f]{32}:[A-Z2-9]{16}$/);
    const other = new ProfileStore(memoryStorage());
    other.importPairing(pair);
    assert.deepEqual(other.get(), p);
    assert.throws(() => other.importPairing("espb2:nope"), /not a pairing string/);
    s.setPassphrase("correct horse battery");
    assert.notEqual(C.hex(await s.master()), C.hex(m1));
    s.clear();
    assert.equal(s.get(), null);
    assert.equal(new ProfileStore(null).get(), null);
});

test("code strength hints", () => {
    assert.equal(codeStrength("abcdefgh"), "weak");
    assert.equal(codeStrength("Passw0rd"), "weak");
    assert.equal(codeStrength("abcdefghijkl"), "ok");
    assert.equal(codeStrength(randomCode()), "strong");
    assert.equal(codeStrength(""), "weak");
});
