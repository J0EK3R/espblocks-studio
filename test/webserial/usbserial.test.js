// usbserial.test.js - the WebUSB serial drivers (editor/usbserial) against a fake USBDevice.
//
// The fake records every control transfer so the CH340 / CDC-ACM requests can be compared with the protocol
// reference (see the header of editor/usbserial/ch34x.ts and cdc-acm.ts). No real hardware is involved.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { WebUsbSerialPort, READ_AHEAD } = require("../../built/editor/usbserial/usb-serial-port");
const { ch34xDivisor } = require("../../built/editor/usbserial/ch34x");
const { WebUsbSerialApi, serialKind, serialApi, isAndroidLike, otherMethod } = require("../../built/editor/usbserial/serial-api");

/** Descriptor of a CH340: one vendor class interface with bulk IN 2 / OUT 2 and an interrupt IN 1. */
function ch340Config() {
    return { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xff, interfaceSubclass: 1, interfaceProtocol: 2, endpoints: [
        { endpointNumber: 2, direction: "in", type: "bulk", packetSize: 32 }, { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 32 },
        { endpointNumber: 1, direction: "in", type: "interrupt", packetSize: 8 }] }] }] };
}

/** Descriptor of a CDC-ACM device (CH9102 / ESP32-S2): communication interface 0, data interface 1 (alt 0 empty, alt 1 with bulk). */
function cdcConfig() {
    return { configurationValue: 1, interfaces: [
        { interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 2, interfaceSubclass: 2, interfaceProtocol: 1, endpoints: [{ endpointNumber: 1, direction: "in", type: "interrupt", packetSize: 8 }] }] },
        { interfaceNumber: 1, alternates: [
            { alternateSetting: 0, interfaceClass: 10, interfaceSubclass: 0, interfaceProtocol: 0, endpoints: [] },
            { alternateSetting: 1, interfaceClass: 10, interfaceSubclass: 0, interfaceProtocol: 0, endpoints: [
                { endpointNumber: 3, direction: "in", type: "bulk", packetSize: 64 }, { endpointNumber: 3, direction: "out", type: "bulk", packetSize: 64 }] }] }] };
}

/** A fake USBDevice: IN transfers wait for data pushed with feed(); unplug() makes everything fail. */
class FakeDevice {
    constructor(vendorId, productId, config) {
        Object.assign(this, { vendorId, productId, productName: "fake", opened: false, configuration: null, configurations: [config] });
        this.controls = []; this.outs = []; this.claimed = []; this.alts = []; this.halts = [];
        this.inWaiters = []; this.inData = []; this.gone = false; this.maxInflight = 0; this.openCount = 0;
    }
    async open() { if (this.gone) throw new Error("NotFound"); this.opened = true; this.openCount++; }
    async close() { this.opened = false; this.failWaiters(new Error("closed")); }
    async selectConfiguration() { this.configuration = this.configurations[0]; }
    async claimInterface(n) { this.claimed.push(n); }
    async releaseInterface(n) { this.claimed = this.claimed.filter(x => x !== n); }
    async selectAlternateInterface(n, a) { this.alts.push([n, a]); }
    async controlTransferOut(setup, data) { if (this.gone) throw new Error("gone"); this.controls.push({ ...setup, data: data && Array.from(data) }); return { status: "ok", bytesWritten: data ? data.length : 0 }; }
    async transferOut(ep, data) { if (this.gone) throw new Error("gone"); this.outs.push({ ep, data: Array.from(data) }); return { status: "ok", bytesWritten: data.length }; }
    async clearHalt(dir, ep) { this.halts.push([dir, ep]); }
    transferIn(ep, length) {
        if (this.gone) return Promise.reject(new Error("gone"));
        return new Promise((resolve, reject) => {
            this.inWaiters.push({ resolve, reject, length });
            this.maxInflight = Math.max(this.maxInflight, this.inWaiters.length);
            this.deliver();
        });
    }
    /** Queues a result for the next pending IN transfer. */
    feed(bytesOrStatus) { this.inData.push(bytesOrStatus); this.deliver(); }
    deliver() {
        while (this.inWaiters.length && this.inData.length) {
            const w = this.inWaiters.shift(); const d = this.inData.shift();
            if (typeof d === "string") { w.resolve({ status: d }); continue; }
            const buf = Uint8Array.from(d);
            w.resolve({ status: "ok", data: new DataView(buf.buffer) });
        }
    }
    failWaiters(err) { for (const w of this.inWaiters.splice(0)) w.reject(err); }
    unplug() { this.gone = true; this.failWaiters(new Error("The device was disconnected.")); }
}

/** A fake navigator.usb with an event target for disconnect. */
function fakeUsb(devices = [], pick = null) {
    const listeners = [];
    return {
        getDevices: async () => devices,
        requestDevice: async () => { if (!pick) { const e = new Error("none"); e.name = "NotFoundError"; throw e; } return pick; },
        addEventListener: (_t, l) => listeners.push(l),
        removeEventListener: (_t, l) => listeners.splice(listeners.indexOf(l), 1),
        fire: device => listeners.slice().forEach(l => l({ device })),
        listeners
    };
}

const vendor = c => ({ requestType: "vendor", recipient: "device", request: c.request, value: c.value, index: c.index });
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));

test("ch340: baud divisor values and accuracy at all flasher speeds", () => {
    assert.deepEqual([ch34xDivisor(115200).a, ch34xDivisor(115200).b], [0xcc83, 0x08]);
    assert.deepEqual([ch34xDivisor(921600).a, ch34xDivisor(921600).b], [0xf983, 0x81]);
    assert.deepEqual([ch34xDivisor(9600).a & 3, ch34xDivisor(9600).a >> 8], [2, 0xb2]);        // slow rates use the prescaler
    for (const baud of [9600, 115200, 230400, 460800, 921600]) {
        const err = Math.abs(ch34xDivisor(baud).actual - baud) / baud;
        assert.ok(err < 0.005, `${baud} baud off by ${(err * 100).toFixed(3)} %`);
    }
    assert.throws(() => ch34xDivisor(0));
});

test("ch340: open sends init, baud, line control and releases DTR/RTS", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    assert.deepEqual(dev.controls.map(c => [c.request, c.value, c.index]), [
        [0xa1, 0, 0], [0x9a, 0x1312, 0xcc83], [0x9a, 0x0f2c, 0x08], [0x9a, 0x2518, 0xc3], [0xa4, 0xffff, 0]]);
    assert.ok(dev.controls.every(c => c.requestType === "vendor" && c.recipient === "device"));
    assert.deepEqual(dev.claimed, [0]);
    assert.deepEqual(port.getInfo(), { usbVendorId: 0x1a86, usbProductId: 0x7523 });
    await port.close();
    assert.deepEqual(dev.claimed, []);
    assert.equal(dev.opened, false);
});

test("ch340: DTR/RTS are active low and a missing member keeps its value (classic reset sequence)", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    dev.controls.length = 0;
    // esptool classic reset: D0 R1 W D1 R0 W D0
    await port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await port.setSignals({ dataTerminalReady: true });
    await port.setSignals({ requestToSend: false });
    await port.setSignals({ dataTerminalReady: false });
    assert.deepEqual(dev.controls.map(c => c.value), [0xffbf, 0xff9f, 0xffdf, 0xffff]);
    assert.ok(dev.controls.every(c => c.request === 0xa4));
    await port.setBaudRate(460800);
    const last = dev.controls.slice(-2);
    assert.deepEqual(last.map(c => [c.request, c.value, c.index]), [[0x9a, 0x0f2c, ch34xDivisor(460800).b], [0x9a, 0x2518, 0xc3]]);
    await port.close();
});

test("streaming: READ_AHEAD transfers in flight, no byte lost or reordered under a slow consumer", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 921600 });
    await tick();
    assert.equal(dev.inWaiters.length, READ_AHEAD);
    assert.equal(dev.inWaiters[0].length, 32 * 8);
    const expected = [];
    for (let i = 0; i < 500; i++) { const chunk = Array.from({ length: 1 + (i % 32) }, (_, k) => (i + k) & 0xff); expected.push(...chunk); dev.feed(chunk); }
    const reader = port.readable.getReader();
    const got = [];
    while (got.length < expected.length) {
        const { value } = await reader.read();
        got.push(...value);
        if (got.length % 7 === 0) await tick(1);          // slow consumer
    }
    assert.deepEqual(got, expected);
    assert.ok(dev.maxInflight <= READ_AHEAD);
    reader.releaseLock();
    await port.close();
});

test("streaming: a stalled endpoint is cleared and reading continues", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    dev.feed([1, 2]); dev.feed("stall"); dev.feed([3]);
    const reader = port.readable.getReader();
    const got = [];
    while (got.length < 3) got.push(...(await reader.read()).value);
    assert.deepEqual(got, [1, 2, 3]);
    assert.deepEqual(dev.halts, [["in", 2]]);
    reader.releaseLock();
    await port.close();
});

test("write: large buffers are split into 4096 byte transfers in order", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    const data = Uint8Array.from({ length: 10000 }, (_, i) => i & 0xff);
    const w = port.writable.getWriter();
    await w.write(data);
    w.releaseLock();
    assert.deepEqual(dev.outs.map(o => o.data.length), [4096, 4096, 1808]);
    assert.ok(dev.outs.every(o => o.ep === 2));
    assert.deepEqual(dev.outs.flatMap(o => o.data), Array.from(data));
    await port.close();
});

test("unplug: the disconnect event errors the stream, close() still works, the port can be opened again", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const usb = fakeUsb([dev]);
    const port = new WebUsbSerialPort(dev, usb);
    await port.open({ baudRate: 115200 });
    assert.equal(usb.listeners.length, 1);
    const reader = port.readable.getReader();
    const pending = reader.read();
    dev.unplug();
    usb.fire(dev);
    await assert.rejects(pending, e => e.name === "NetworkError");
    reader.releaseLock();
    await port.close();
    assert.equal(usb.listeners.length, 0);
    dev.gone = false;
    await port.open({ baudRate: 115200 });           // replugged: new streams
    assert.ok(port.readable && port.writable);
    await port.close();
});

test("unplug: a failing transfer alone also errors the stream", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    const reader = port.readable.getReader();
    const pending = reader.read();
    dev.unplug();
    await assert.rejects(pending, e => e.name === "NetworkError");
    await port.close();
});

test("open errors: a claim failure is reported as 'Failed to open serial port' and releases the device", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    dev.claimInterface = async () => { throw new Error("Unable to claim interface"); };
    const port = new WebUsbSerialPort(dev, null);
    await assert.rejects(port.open({ baudRate: 115200 }), e => e.name === "NetworkError" && /Failed to open serial port/.test(e.message));
    assert.equal(dev.opened, false);
});

test("cdc-acm: claims both interfaces, selects the data alternate, line coding and control lines", async () => {
    const dev = new FakeDevice(0x1a86, 0x55d4, cdcConfig());       // CH9102 of the iot:bit
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 460800 });
    assert.deepEqual(dev.claimed, [0, 1]);
    assert.deepEqual(dev.alts, [[1, 1]]);
    const [coding, lines] = dev.controls;
    assert.deepEqual([coding.requestType, coding.recipient, coding.request, coding.index], ["class", "interface", 0x20, 0]);
    assert.deepEqual(coding.data, [0x00, 0x08, 0x07, 0x00, 0, 0, 8]);       // 460800 = 0x00070800 little endian, 1 stop, no parity, 8 bits
    assert.deepEqual([lines.request, lines.value], [0x22, 0]);
    await port.setSignals({ dataTerminalReady: true, requestToSend: true });
    assert.equal(dev.controls.at(-1).value, 3);
    await port.setSignals({ requestToSend: false });
    assert.equal(dev.controls.at(-1).value, 1);
    // bulk traffic uses the data interface endpoints
    dev.feed([9]);
    const reader = port.readable.getReader();
    assert.deepEqual(Array.from((await reader.read()).value), [9]);
    reader.releaseLock();
    const w = port.writable.getWriter(); await w.write(Uint8Array.of(1, 2)); w.releaseLock();
    assert.equal(dev.outs[0].ep, 3);
    await port.close();
});

test("api: selection by user agent, supported devices only, cached ports, cancel message", async () => {
    const androidUa = "Mozilla/5.0 (Linux; Android 13; 21051182G) Chrome/148 Mobile Safari/537.36";
    assert.equal(serialKind({ serial: {}, usb: {}, userAgent: androidUa }), "webusb");
    assert.equal(serialKind({ serial: {}, userAgent: androidUa }), "web-serial");        // Android without WebUSB
    const ch340 = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const other = new FakeDevice(0x046d, 0xc077, { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 3, interfaceSubclass: 0, interfaceProtocol: 0, endpoints: [] }] }] });
    const api = new WebUsbSerialApi(fakeUsb([ch340, other], ch340));
    const ports = await api.getPorts();
    assert.equal(ports.length, 1);
    assert.equal(ports[0], (await api.getPorts())[0]);
    assert.equal(await api.requestPort(), ports[0]);
    await assert.rejects(new WebUsbSerialApi(fakeUsb([], null)).requestPort(), e => e.name === "NotFoundError" && /data cable/.test(e.message) && /OTG/.test(e.message));
    await assert.rejects(new WebUsbSerialApi(fakeUsb([], other)).requestPort(), e => e.name === "NotSupportedError");
    const nav = { usb: fakeUsb([ch340]), userAgent: androidUa };
    assert.equal(serialApi(nav), serialApi(nav));
});

test("esptool-js Transport works on the WebUSB port (connect, reset lines, in-place baud change, disconnect)", async () => {
    const { Transport } = await import("esptool-js");
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    const t = new Transport(port, false);
    await t.connect(115200);
    assert.equal(t.getVid(), 0x1a86);
    dev.controls.length = 0;
    await t.setDTR(false); await t.setRTS(true);
    assert.ok(dev.controls.some(c => c.request === 0xa4 && c.value === 0xffbf));
    const opens = dev.openCount;
    const reopened = await t.changeBaudrate(460800);
    assert.equal(reopened, false);                  // done in place by setBaudRate, no close/open
    assert.equal(dev.openCount, opens);
    // data reaches the SLIP reader of esptool-js
    const reader = (async () => { const out = []; await t.rawRead(d => out.push(...d), () => out.length >= 3); return out; })();
    dev.feed([1, 2, 3]);
    assert.deepEqual(await reader, [1, 2, 3]);
    await t.disconnect();
    assert.equal(dev.opened, false);
});

test("detection: Android UA, Chrome 'Desktop site' mode (Linux UA + touch + coarse primary pointer), laptops, ChromeOS, manual choice", () => {
    const androidUa = "Mozilla/5.0 (Linux; Android 13; 21051182G) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36";
    const desktopSite = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
    const crOs = "Mozilla/5.0 (X11; CrOS x86_64 15917.0.0) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36";
    const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36";
    const base = { serial: {}, usb: {} };
    // Android UA, any pointer facts
    assert.equal(serialKind({ ...base, userAgent: androidUa }), "webusb");
    assert.equal(serialKind({ ...base, userAgent: androidUa, maxTouchPoints: 5, coarsePointer: true }), "webusb");
    // desktop-site tablet: Linux UA + usb + touch points + coarse primary pointer
    assert.equal(serialKind({ ...base, userAgent: desktopSite, maxTouchPoints: 5, coarsePointer: true }), "webusb");
    assert.equal(isAndroidLike({ ...base, userAgent: desktopSite, maxTouchPoints: 5, coarsePointer: true }), true);
    // every missing ingredient keeps Web Serial
    assert.equal(serialKind({ ...base, userAgent: desktopSite }), "web-serial");                                          // plain Linux desktop
    assert.equal(serialKind({ ...base, userAgent: desktopSite, maxTouchPoints: 0, coarsePointer: false }), "web-serial");
    assert.equal(serialKind({ ...base, userAgent: desktopSite, maxTouchPoints: 10, coarsePointer: false }), "web-serial"); // Linux touch laptop: fine primary pointer
    assert.equal(serialKind({ ...base, userAgent: desktopSite, maxTouchPoints: 1, coarsePointer: true }), "web-serial");
    assert.equal(serialKind({ serial: {}, userAgent: desktopSite, maxTouchPoints: 5, coarsePointer: true }), "web-serial");  // no WebUSB at all
    assert.equal(serialKind({ ...base, userAgent: crOs, maxTouchPoints: 5, coarsePointer: true }), "web-serial");
    assert.equal(serialKind({ ...base, userAgent: win, maxTouchPoints: 5, coarsePointer: true }), "web-serial");
    assert.equal(serialKind({ usb: {}, userAgent: desktopSite }), null);
    // manual choice wins when satisfiable
    assert.equal(serialKind({ ...base, userAgent: androidUa, usbMethod: "serial" }), "web-serial");
    assert.equal(serialKind({ ...base, userAgent: desktopSite, usbMethod: "webusb" }), "webusb");
    assert.equal(serialKind({ serial: {}, userAgent: androidUa, usbMethod: "webusb" }), "web-serial");                      // cannot be satisfied
    assert.equal(serialKind({ ...base, userAgent: androidUa, usbMethod: "auto" }), "webusb");
    // the switch target
    assert.equal(otherMethod({ ...base, userAgent: androidUa }), "web-serial");
    assert.equal(otherMethod({ ...base, userAgent: desktopSite }), "webusb");
    assert.equal(otherMethod({ serial: {}, userAgent: desktopSite }), null);
});

test("ch340: an in-place baud change writes the divisor and the line control register again", async () => {
    const dev = new FakeDevice(0x1a86, 0x7523, ch340Config());
    const port = new WebUsbSerialPort(dev, null);
    await port.open({ baudRate: 115200 });
    dev.controls.length = 0;
    await port.setBaudRate(921600);
    assert.deepEqual(dev.controls.map(c => [c.request, c.value, c.index]), [[0x9a, 0x1312, 0xf983], [0x9a, 0x0f2c, 0x81], [0x9a, 0x2518, 0xc3]]);
    await port.close();
});
