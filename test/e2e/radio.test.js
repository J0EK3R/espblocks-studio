// radio.test.js - Playwright tests of the simulated Radio blocks: two simulator instances (pages of one browser
// context) exchange number / string / value packets over the BroadcastChannel "ether"; the group filter works; the
// inject panel plays a second board. Needs `npm run build` first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { chromium } = require("playwright-core");
const { compileJs, setBoard } = require("../../scripts/pxtc-node");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
let server, baseUrl, browser, context;
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    context = await browser.newContext();   // one context: the pages share BroadcastChannel
});
test.after(async () => { await browser.close(); server.close(); });

/** Compiles `src` and runs it in a fresh simulator page. */
async function runProgram(src) {
    setBoard("iotbit");
    const js = await compileJs(src);
    assert.ok(js.success, "compile failed: " + js.diagnostics);
    const page = await context.newPage();
    page.on("pageerror", e => assert.fail("simulator page error: " + e.message));
    await page.goto(baseUrl + "/simulator.html");
    await page.evaluate(code => window.postMessage({ type: "run", code, id: "radio", options: {}, mute: true, storedState: {}, srcLanguage: "ts" }, "*"), js.js);
    await page.waitForTimeout(800);
    return page;
}

const received = page => page.evaluate(() => pxsim.board().state.radio.received);
const sendFrom = (page, fn) => page.evaluate(fn);

const RECEIVER = group => `
radio.setGroup(${group})
radio.onReceivedNumber(function (n) { basic.showNumber(n) })
radio.onReceivedString(function (s) { basic.showString(s) })
radio.onReceivedValue(function (name, v) { basic.showString(name) })
`;

test("two simulator instances in one group exchange number, string and value", { timeout: 60000 }, async () => {
    const rx = await runProgram(RECEIVER(7));
    const tx = await runProgram('radio.setGroup(7)\nradio.sendNumber(42)\n');
    assert.equal(await received(rx), "42");
    await tx.close();
    const tx2 = await runProgram('radio.setGroup(7)\nradio.sendString("hi")\n');
    assert.equal(await received(rx), "hi");
    await tx2.close();
    const tx3 = await runProgram('radio.setGroup(7)\nradio.sendValue("t", 3)\n');
    assert.equal(await received(rx), "t = 3");
    await tx3.close();
    await rx.close();
});

test("a packet of another group is ignored", { timeout: 60000 }, async () => {
    const rx = await runProgram(RECEIVER(7));
    const tx = await runProgram('radio.setGroup(8)\nradio.sendNumber(99)\n');
    assert.equal(await received(rx), "");
    await tx.close();
    await rx.close();
});

test("the inject panel appears with the first radio block and delivers a packet", { timeout: 60000 }, async () => {
    const page = await runProgram(RECEIVER(3));
    await page.evaluate(() => pxsim.board().updateView());   // background pages skip their redraw
    assert.equal(await page.locator("#esp-radio").isVisible(), true);
    await page.locator("#esp-radio-kind").selectOption("number");
    await page.locator("#esp-radio-val").fill("5");
    await page.locator("#esp-radio-inject").click();
    assert.equal(await received(page), "5");
    await page.evaluate(() => pxsim.board().updateView());
    assert.match(await page.locator("#esp-radio-log").textContent(), /received: 5/);
    await page.close();
});
