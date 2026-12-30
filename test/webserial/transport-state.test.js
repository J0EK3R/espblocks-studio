// transport-state.test.js - the badge rules of the device UI (task 233): per board and transport, "unsupported / none /
// configured / online", the multi-target summary, the board picture mapping and the files behind it. Needs `npm run build` first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { badgeState, deviceBadges, summarize, usableCount, boardIdOfTitle, KNOWN_BOARD_TITLES, badgeText } = require("../../built/editor/devices/transport-state");
const { boardImageUrl } = require("../../built/editor/devices/board-art");
const { BOARD_NAMES } = require("../../built/editor/espnow/espnow-plugin");
const { BOARD_TRANSPORTS } = require("../../built/editor/transport/board-transports");

const T = (online, data) => ({ lastSeen: 1, online, data });
const env = (o = {}) => ({ hasBlePin: n => n === "ESPBlocks-AAAA", hasProfile: true, hasBroker: true, brokerLive: false, ...o });
const dev = (title, transports) => ({ id: "a1b2c3d4e5f6", name: "X", boardTitle: title, lastSeen: 1, transports });

test("a board that was never seen over a transport shows it as not set up; a seen one as set up, online when reachable", () => {
    const d = dev("iot:bit", { mqtt: T(true), espnow: T(false) });
    assert.equal(badgeState(d, "mqtt", env()), "online");
    assert.equal(badgeState(d, "espnow", env()), "configured");
    assert.equal(badgeState(d, "usb", env()), "none");
});

test("Bluetooth counts as set up only with a stored PIN of that device name", () => {
    const d = dev("Fox:bit", { ble: T(null, { name: "ESPBlocks-AAAA" }) });
    assert.equal(badgeState(d, "ble", env()), "configured");
    assert.equal(badgeState(d, "ble", env({ hasBlePin: () => false })), "none");
});

test("radio needs the access code, WiFi the broker settings", () => {
    const d = dev("iot:bit", { espnow: T(true), mqtt: T(true) });
    assert.equal(badgeState(d, "espnow", env({ hasProfile: false })), "none");
    assert.equal(badgeState(d, "mqtt", env({ hasBroker: false })), "none");
});

test("the MQTT badge is the editor's broker: none without settings, configured, online while a board answered", () => {
    const d = dev("iot:bit", {});
    assert.equal(badgeState(d, "broker", env({ hasBroker: false })), "none");
    assert.equal(badgeState(d, "broker", env()), "configured");
    assert.equal(badgeState(d, "broker", env({ brokerLive: true })), "online");
});

test("a Web-bit V2 has no Bluetooth badge at all; an unknown board shows every badge", () => {
    const web = deviceBadges(dev("Web-bit V2", {}), env()).map(b => b.badge);
    assert.deepEqual(web, ["usb", "espnow", "mqtt", "broker"]);
    assert.equal(deviceBadges(dev("", {}), env()).length, 5);
    assert.equal(badgeState(dev("Web-bit V2", { ble: T(null) }), "ble", env()), "unsupported");
});

test("several targets: a badge is online only when it is online on all, configured when set up on all", () => {
    const a = dev("iot:bit", { mqtt: T(true), usb: T(null) }), b = dev("Fox:bit", { mqtt: T(false) });
    const s = Object.fromEntries(summarize([a, b], env()).map(x => [x.badge, x.state]));
    assert.equal(s.mqtt, "configured");
    assert.equal(s.usb, "none");
    assert.equal(usableCount(a, env()), 2);
});

test("badge text never relies on colour: it names transport and state", () => {
    assert.equal(badgeText("mqtt", "configured"), "WiFi: set up, not reachable now");
    assert.match(badgeText("espnow", "none"), /Radio \(ESP-NOW\): not set up/);
});

test("every known board title maps to a board with a photo, and the table covers all editor board names", () => {
    const root = path.resolve(__dirname, "../..");
    for (const title of KNOWN_BOARD_TITLES) {
        const id = boardIdOfTitle(title);
        assert.ok(BOARD_TRANSPORTS[id], title + " is a known board");
        assert.ok(fs.existsSync(path.join(root, "docs/static/boards", id + ".jpg")), id + " photo");
    }
    for (const n of BOARD_NAMES.filter(n => n !== "?")) assert.ok(boardIdOfTitle(n), n + " has an id");
    assert.equal(boardIdOfTitle("Nonsense"), null);
    assert.equal(boardImageUrl("foxbit", "https://x.io/espblocks-studio/index.html"), "https://x.io/espblocks-studio/docs/static/boards/foxbit.jpg");
});
