// repocards.test.js - Playwright (Chromium) tests of the repository projects shown as cards on the home page
// (editor/gitstore/repo-cards.ts) against the fake GitHub server (test/helpers/fake-github.js). No real GitHub, no real token.
//
// Covers: look and content of the cards, which projects get one (linked / deleted locally / damaged), the check mark of the
// Repository dialog (default on, survives a reload), Disconnect, PXT re-renders and resizes (exactly one group, no observer loop),
// click / keyboard / double click, offline, revoked token, empty repository, 60 projects, hostile names, and the layout at three sizes
// in both themes. Needs `npm run build` first. Set ESP_SHOTS=<dir> to save screenshots.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const H = require("./gitstore.helpers");
const { FakeGitHub } = require("../helpers/fake-github");

const SHOTS = process.env.ESP_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") }); };
const TOKEN = H.TOKEN;

let env;
test.before(async () => { env = await H.environment(); });
test.after(async () => { await env.close(); });

/** A test with its own fake server and studio pages. */
const withFake = (opts, body) => async () => {
    const fake = new FakeGitHub(opts);
    fake.addToken(TOKEN);
    await fake.start();
    const e = { ...env, fake };
    const pages = [];
    const open = async (o = {}) => { const p = await H.openStudio(e, o); pages.push(p); return p; };
    try { await body({ e, fake, open }); } finally { for (const p of pages) await p.context().close().catch(() => undefined); await fake.stop(); }
};

/** Metadata file of a seeded repository project. */
const meta = (id, name, board = "iotbit") => JSON.stringify({ format: 1, id, name, board, target: "espblocks", editor: "blocksprj" });
/** A repository id that is valid (version 4 shape) and unique per number. */
const uuid = n => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

/** Seeds projects into the fake repository with ONE commit. `list` = [[name, number, extraFiles?]]. */
function seed(fake, list) {
    const files = {};
    for (const [name, n, extra = {}] of list) {
        const folder = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "p"}-${String(n).padStart(8, "0")}`;
        Object.assign(files, {
            [`espblocks/${folder}/espblocks-project.json`]: meta(uuid(n), name), [`espblocks/${folder}/main.ts`]: "", [`espblocks/${folder}/main.blocks`]: "<xml/>",
            [`espblocks/${folder}/pxt.json`]: JSON.stringify({ name, dependencies: { core: "*" }, files: ["main.ts", "main.blocks"] })
        });
        for (const [f, c] of Object.entries(extra)) files[`espblocks/${folder}/${f}`] = c;
    }
    fake.commitFiles(files, "seed");
}

/** Connects (Repository dialog open afterwards) and closes the dialog. */
async function connectAndClose(page) {
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
}

const group = page => page.locator("#esp-repo-cards");
const repoCards = page => page.locator("#esp-repo-cards .esp-rc-card");
/** Waits until exactly `n` repository cards are shown. */
const waitCards = async (page, n, timeout = 20000) => {
    try { await page.waitForFunction(k => document.querySelectorAll("#esp-repo-cards .esp-rc-card").length === k, n, { timeout }); }
    catch (e) { throw new Error(`expected ${n} repository card(s): ${await H.describePage(page)}`); }
};
const names = page => page.evaluate(() => Array.from(document.querySelectorAll("#esp-repo-cards .esp-rc-name")).map(n => n.textContent));
const noDialog = async page => assert.equal(await page.locator(".esp-dlg-backdrop").count(), 0, "no dialog is open");

test("there is a build to test", () => { assert.ok(env.baseUrl); });

test("a repository-only project is a card that looks different; a stored local project has none; Open installs it and the card goes", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Beta robot", 2], ["Alpha car", 1]]);
    const page = await open();
    const local = await H.createProject(page, "On this device", "L");
    await connectAndClose(page);
    await waitCards(page, 2);
    assert.deepEqual(await names(page), ["Alpha car", "Beta robot"]);
    const first = repoCards(page).first();
    const css = await first.evaluate(n => { const c = getComputedStyle(n); return [c.borderTopStyle, c.borderTopWidth]; });
    assert.deepEqual(css, ["dashed", "2px"]);
    assert.match(await first.innerText(), /In repository/);
    assert.match(await first.innerText(), /iot:bit - not on this device/);
    assert.equal(await first.locator(".esp-rc-open").innerText(), "Open");
    assert.equal(await first.locator(".esp-rc-label svg").count(), 1, "cloud icon");
    assert.match(await group(page).locator(".esp-rc-title").innerText(), /^In the repository: owner\/store$/);
    // the local card is solid and has its own buttons, nothing of the repository group
    assert.equal(await page.locator(".esp-rc-card .esp-card-edit, .esp-rc-card .esp-card-delete").count(), 0);
    assert.equal(await page.locator(`.esp-card-actions[data-project-id="${local}"] .esp-card-edit`).count(), 1);
    // the group sits below the project carousel
    const order = await page.evaluate(() => { const a = document.querySelector(".carouselouter:has(.newprojectcard)"); return a.nextElementSibling && a.nextElementSibling.id; });
    assert.equal(order, "esp-repo-cards");
    // upload the local project: it is linked and live, so it gets no repository card
    await H.pressCloud(page, local);
    await H.waitState(page, local, "uptodate");
    assert.deepEqual(await names(page), ["Alpha car", "Beta robot"]);
    // Open: installs and opens the project, back home the card is gone
    await repoCards(page).first().locator(".esp-rc-open").click();
    await page.waitForSelector("#editortools", { timeout: 30000 });
    const hid = await page.evaluate(() => window.__espExt.projectView.state.header.id);
    await page.evaluate(() => window.__espExt.projectView.openHome());
    await page.waitForSelector(`.esp-card-actions[data-project-id="${hid}"]`);
    await waitCards(page, 1);
    assert.deepEqual(await names(page), ["Beta robot"]);
    H.noErrors(page);
}));

test("deleting the local copy of a stored project shows its repository card at once; Open installs a fresh copy", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    const id = await H.createProject(page, "Stored one", "S");
    await connectAndClose(page);
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    assert.equal(await repoCards(page).count(), 0);
    assert.equal(await group(page).count(), 0, "all projects are local: no group");
    await page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-delete`).click();
    await page.locator("#esp-delete-dialog .esp-danger").click();
    await H.settle(page);
    await waitCards(page, 1);
    assert.deepEqual(await names(page), ["Stored one"]);
    const before = fake.log.length;
    await repoCards(page).first().click();
    await page.waitForSelector("#editortools", { timeout: 30000 });
    const nid = await page.evaluate(() => window.__espExt.projectView.state.header.id);
    assert.notEqual(nid, id);
    assert.equal((await H.filesOf(page, nid))["marker.ts"], "// S");
    await page.evaluate(() => window.__espExt.projectView.openHome());
    await page.waitForSelector(`.esp-card-actions[data-project-id="${nid}"]`);
    await waitCards(page, 0);
    assert.ok(fake.log.length > before);
    H.noErrors(page);
}));

test("the check mark: on by default, off removes the group, a reload keeps it off, on brings it back; Disconnect removes it", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Only remote", 1]]);
    const page = await open();
    await H.connect(page, "owner/store", TOKEN);
    const box = page.locator("#esp-gs-showcards");
    assert.equal(await box.isChecked(), true, "default on");
    assert.match(await page.locator("#esp-gs-repo label[for=esp-gs-showcards]").innerText(), /Show the repository's projects on the home page/);
    await shot(page, "dialog-check-mark");
    await box.uncheck();
    await waitCards(page, 0);
    assert.equal(await group(page).count(), 0);
    await H.closeRepo(page);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.waitForTimeout(2500);                                   // the first read of a reload has finished by now
    assert.equal(await group(page).count(), 0, "still off after a reload");
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor();
    assert.equal(await page.locator("#esp-gs-showcards").isChecked(), false);
    await page.locator("#esp-gs-showcards").check();
    await waitCards(page, 1);
    await H.closeRepo(page);
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor();
    await page.locator("#esp-gs-repo button", { hasText: "Disconnect" }).click();
    await page.locator("#esp-gs-disconnect .esp-danger").click();
    await waitCards(page, 0);
    assert.equal(await group(page).count(), 0);
    H.noErrors(page);
}));

test("PXT re-renders and resizes: exactly one group, and an idle page causes no DOM changes of ours (no observer loop)", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Remote A", 1], ["Remote B", 2]]);
    const page = await open();
    const a = await H.createProject(page, "Local A", "A");
    await connectAndClose(page);
    await waitCards(page, 2);
    // PXT drops our container (as a re-render of the parent may do): it comes back, once
    await page.evaluate(() => document.getElementById("esp-repo-cards").remove());
    await waitCards(page, 2);
    assert.equal(await group(page).count(), 1);
    // a round trip through the editor re-renders the whole home page; the repository is not read again within a minute
    const reads = () => fake.log.filter(r => /\/git\/trees\//.test(r.path)).length;
    const readsBefore = reads();
    await H.editProject(page, a, "marker.ts", "// A2\n");
    await page.waitForTimeout(1000);
    assert.equal(reads(), readsBefore, "no extra read when the home page is shown again");
    await waitCards(page, 2);
    assert.equal(await group(page).count(), 1);
    for (const [w, h] of [[390, 844], [1000, 475], [1280, 800]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(300);
        assert.equal(await group(page).count(), 1, `${w}x${h}`);
        assert.equal(await repoCards(page).count(), 2);
    }
    // idle: the group is not rebuilt (the cards stay the very same nodes) and its subtree does not change
    const changes = await page.evaluate(() => new Promise(resolve => {
        const g = document.getElementById("esp-repo-cards");
        let n = 0;
        new MutationObserver(m => { n += m.length; }).observe(g, { childList: true, subtree: true, attributes: true, characterData: true });
        window.dispatchEvent(new Event("resize"));
        setTimeout(() => resolve(n), 1500);
    }));
    assert.equal(changes, 0, "no rebuild without a reason");
    H.noErrors(page);
}));

test("a click, Enter on the button and a double click each open the project once; a damaged project has no card", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Click me", 1], ["Key me", 2], ["Twice me", 3]]);
    fake.commitFiles({ "espblocks/broken-99999999/espblocks-project.json": "{ not json", "espblocks/broken-99999999/pxt.json": "{}" }, "broken");
    const page = await open();
    await connectAndClose(page);
    await waitCards(page, 3);
    assert.match(await group(page).locator(".esp-rc-title").innerText(), /\(1 not shown, see Repository\)/);
    const count = () => H.projectsOf(page).then(p => p.length);
    const back = async () => {
        await page.waitForSelector("#editortools", { timeout: 30000 });
        await page.evaluate(() => window.__espExt.projectView.openHome());
        await page.waitForSelector(".newprojectcard");
    };
    const start = await count();
    // keyboard: focus the Open button of the second card, press Enter
    await repoCards(page).nth(1).locator(".esp-rc-open").focus();
    await page.keyboard.press("Enter");
    await back();
    assert.equal(await count(), start + 1);
    await waitCards(page, 2);
    // double click on the first card
    await repoCards(page).first().dblclick();
    await back();
    await page.waitForTimeout(500);
    assert.equal(await count(), start + 2, "one project, not two");
    assert.deepEqual((await H.projectsOf(page)).map(p => p.name).sort().filter(n => /me$/.test(n)), ["Click me", "Key me"]);
    H.noErrors(page);
}));

test("offline and a revoked token: a note, never a dialog; the last list stays when only the network is down", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Remote one", 1]]);
    const page = await open();
    await connectAndClose(page);
    await waitCards(page, 1);
    // network down, then Refresh in the group
    fake.offline = true;
    await group(page).locator(".esp-rc-small").click();
    await page.waitForFunction(() => /not reachable, shown as of \d/.test(document.querySelector("#esp-repo-cards .esp-rc-note")?.textContent || ""));
    assert.equal(await repoCards(page).count(), 1, "the last list stays");
    await noDialog(page);
    await shot(page, "note-offline");
    fake.offline = false;
    await group(page).locator(".esp-rc-small").click();
    await page.waitForFunction(() => !document.querySelector("#esp-repo-cards .esp-rc-note"));
    // token revoked: the cards are hidden and the way out is named
    fake.tokens.clear();
    await group(page).locator(".esp-rc-small").click();
    await page.waitForFunction(() => /token no longer works/.test(document.querySelector("#esp-repo-cards .esp-rc-note")?.textContent || ""));
    assert.equal(await repoCards(page).count(), 0);
    assert.equal(await group(page).locator(".esp-rc-small").count(), 0);
    await noDialog(page);
    await shot(page, "note-token");
    H.noErrors(page);
}));

test("an empty repository shows no group; 60 projects show 48 cards and a line for the rest", { timeout: 300000 }, withFake({ empty: true }, async ({ fake, open }) => {
    const page = await open();
    await connectAndClose(page);
    await page.waitForTimeout(500);
    assert.equal(await group(page).count(), 0);
    seed(fake, Array.from({ length: 60 }, (_, i) => [`Project ${String(i).padStart(2, "0")}`, i + 1]));
    await H.clickRepoButton(page);                                      // opening the dialog reads the repository
    await page.locator("#esp-gs-repo").waitFor({ timeout: 60000 });
    await H.closeRepo(page);
    await waitCards(page, 48, 60000);
    assert.match(await group(page).innerText(), /and 12 more in the Repository dialog/);
    await shot(page, "many-cards");
    H.noErrors(page);
}));

test("hostile names are text; a name with markup creates no element", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    seed(fake, [[evil, 1]]);
    const page = await open();
    await page.evaluate(() => { window.__pwned = 0; });
    await connectAndClose(page);
    await waitCards(page, 1);
    assert.equal(await page.locator("#esp-repo-cards img").count(), 0);
    assert.equal((await names(page))[0], evil);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    H.noErrors(page);
}));

for (const hc of [false, true]) {
    for (const [w, h, touch, label] of [[1280, 800, false, "desktop"], [1000, 475, true, "tablet"], [390, 844, true, "phone"]]) {
        const theme = hc ? "high-contrast" : "default";
        test(`layout (${label}, ${theme}): cards are inside the window, 40 px targets, one column on a phone; local and repository cards differ`, { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
            seed(fake, [["Remote with a rather long name that has to wrap", 1], ["Remote two", 2], ["Remote three", 3], ["Remote four", 4]]);
            const page = await open({ width: w, height: h, hc, touch });
            const a = await H.createProject(page, "Local project A", "A");
            await H.createProject(page, "Local project B", "B");
            await connectAndClose(page);
            await waitCards(page, 4);
            await H.pressCloud(page, a);
            await H.waitState(page, a, "uptodate");
            await page.mouse.move(1, 1);
            await page.evaluate(() => document.querySelectorAll(".esp-gs-toast").forEach(t => t.remove()));   // the upload notice would cover the cards in the pictures
            await page.waitForTimeout(400);
            await shot(page, `repocards-${label}-${theme}-top`);
            await group(page).scrollIntoViewIfNeeded();
            await page.evaluate(() => document.getElementById("esp-repo-cards").scrollIntoView({ block: "end" }));
            await page.waitForTimeout(300);
            await shot(page, `repocards-${label}-${theme}-group`);
            const m = await page.evaluate(() => {
                const cards = Array.from(document.querySelectorAll("#esp-repo-cards .esp-rc-card")).map(c => { const r = c.getBoundingClientRect(); return { x: r.x, w: r.width, y: r.y }; });
                const btn = document.querySelector("#esp-repo-cards .esp-rc-open").getBoundingClientRect();
                return { cards, btn: { w: btn.width, h: btn.height }, innerWidth, scrollWidth: document.documentElement.scrollWidth, columns: new Set(cards.map(c => Math.round(c.x))).size };
            });
            for (const c of m.cards) assert.ok(c.x >= 0 && c.x + c.w <= m.innerWidth + 1, `${label}: card inside the window (${c.x}+${c.w} of ${m.innerWidth})`);
            assert.ok(m.btn.w >= 40 && m.btn.h >= 40, `${label}: Open ${m.btn.w}x${m.btn.h}`);
            assert.ok(m.scrollWidth <= m.innerWidth + 1, `${label}: no horizontal scrolling (${m.scrollWidth} > ${m.innerWidth})`);
            if (w === 390) assert.equal(m.columns, 1, "phone: one column");
            else assert.ok(m.columns >= 2, `${label}: a grid (${m.columns} columns)`);
            // the group is not hidden behind the header bar when scrolled into view
            const top = await group(page).evaluate(n => n.getBoundingClientRect().top);
            assert.ok(top >= 0, `group top ${top}`);
            H.noErrors(page);
        }));
    }
}

/** Boxes of name text, time text, puzzle icon and the buttons of the local card `id`, and the card itself. */
const localBoxes = (page, id) => page.evaluate(i => {
    const item = document.querySelector(`.carouselitem:has(.esp-card-actions[data-project-id="${i}"])`);
    const card = item.querySelector(".ui.card");
    const box = r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    const textBox = (node, clip) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        return box({ left: r.left, right: clip ? Math.min(r.right, clip.right) : r.right, top: r.top, bottom: r.bottom });
    };
    const header = card.querySelector(".header");
    return {
        card: box(card.getBoundingClientRect()), header: box(header.getBoundingClientRect()), puzzle: box(card.querySelector(".fileimage").getBoundingClientRect()),
        name: textBox(header.firstChild, header.getBoundingClientRect()), time: textBox(card.querySelector(".meta .date")),
        buttons: [...item.querySelectorAll(".esp-card-actions button")].map(b => box(b.getBoundingClientRect())),
        title: card.getAttribute("title"), cut: header.scrollWidth > header.clientWidth
    };
}, id);
const hit = (a, b) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

for (const hc of [false, true]) {
    for (const [w, h, touch, label] of [[1280, 800, false, "desktop"], [1000, 475, true, "tablet"], [390, 844, true, "phone"]]) {
        for (const connected of [false, true]) {
            const theme = hc ? "high-contrast" : "default";
            test(`local cards (${label}, ${theme}, ${connected ? "connected" : "no repository"}): a long name is not covered; name, buttons and time do not overlap`, { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
                seed(fake, [["Remote with a rather long name that has to wrap around", 1]]);
                const page = await open({ width: w, height: h, hc, touch });
                const long = await H.createProject(page, "Test Github Repository Upload 2", "A");
                const other = await H.createProject(page, "Short", "B");
                if (connected) {
                    await connectAndClose(page);
                    await H.pressCloud(page, long);
                    await H.waitState(page, long, "uptodate");
                    await H.editProject(page, other, "marker.ts", "// B2\n");
                    await H.waitState(page, other, "notstored");
                }
                await page.mouse.move(1, 1);
                await page.evaluate(() => document.querySelectorAll(".esp-gs-toast").forEach(t => t.remove()));
                await page.waitForTimeout(500);
                for (const id of [long, other]) {
                    const b = await localBoxes(page, id);
                    assert.equal(b.buttons.length, connected ? 3 : 2);
                    for (const x of b.buttons) {
                        assert.ok(x.right - x.left >= 40 && x.bottom - x.top >= 40, `${label}: button ${x.right - x.left}x${x.bottom - x.top}`);
                        assert.ok(!hit(x, b.name), `${label}: a button covers the name`);
                        assert.ok(!hit(x, b.time), `${label}: a button covers the time`);
                        assert.ok(!hit(x, b.puzzle), `${label}: a button covers the puzzle icon`);
                        assert.ok(x.left >= b.card.left && x.right <= b.card.right + 1 && x.top >= b.card.top && x.bottom <= b.card.bottom + 1, `${label}: button inside the card`);
                    }
                    assert.ok(!hit(b.name, b.time), `${label}: name and time overlap`);
                    assert.ok(b.header.right >= b.card.right - 40, `${label}: the name has the full card width (${b.header.right} of ${b.card.right})`);
                    assert.equal(b.title, id === long ? "Test Github Repository Upload 2" : "Short", "the full name is the tooltip");
                }
                await shot(page, `localcards-${label}-${theme}-${connected ? "repo" : "norepo"}`);
                H.noErrors(page);
            }));
        }
    }
}

test("a very long name is cut with an ellipsis and is not covered; the repository card name is not covered by Open", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["R".repeat(80), 1]]);
    const page = await open({ width: 1000, height: 475, touch: true });
    const id = await H.createProject(page, "An extremely long project name that cannot possibly fit on one line of the card", "A");
    await connectAndClose(page);
    await waitCards(page, 1);
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    const b = await localBoxes(page, id);
    assert.equal(b.cut, true);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".ui.card.file .header")).textOverflow), "ellipsis");
    for (const x of b.buttons) assert.ok(!hit(x, b.name));
    const rc = await page.evaluate(() => {
        const c = document.querySelector("#esp-repo-cards .esp-rc-card").getBoundingClientRect();
        const n = document.querySelector("#esp-repo-cards .esp-rc-name").getBoundingClientRect(), o = document.querySelector("#esp-repo-cards .esp-rc-open").getBoundingClientRect();
        return { inside: n.left >= c.left && n.right <= c.right + 1, apart: n.bottom <= o.top };
    });
    assert.deepEqual(rc, { inside: true, apart: true });
    H.noErrors(page);
}));
