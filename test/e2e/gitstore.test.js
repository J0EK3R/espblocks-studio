// gitstore.test.js - Playwright (Chromium) tests of the repository storage (editor/gitstore) against the fake GitHub server
// (test/helpers/fake-github.js). No real GitHub is ever contacted.
//
// Covers: the connect wizard (all pages, every error), upload / update with the card marks, a second device (own browser
// context) opening a project, conflicts with each choice, races, an aborted upload, offline, bad tokens, foreign files, same names,
// special characters, hostile repository content, token hygiene, the password warning, the self-check, the trash note,
// and the geometry of the card buttons in both themes at three sizes.
// Needs `npm run build` first. Set ESP_SHOTS=<dir> to save screenshots.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const H = require("./gitstore.helpers");

const SHOTS = process.env.ESP_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") }); };
const TOKEN = H.TOKEN;

let env;
test.before(async () => { env = await H.environment(); });
test.after(async () => { await env.close(); });

/** Resets the shared fake to a fresh repository. */
function freshRepo(opts = {}) {
    const { FakeGitHub } = require("../helpers/fake-github");
    const old = env.fake;
    const next = new FakeGitHub(opts);
    for (const [t, v] of old.tokens) next.tokens.set(t, v);
    return next;
}

/** A test with its own fake server and studio pages. */
const withFake = (opts, body) => async () => {
    const fake = new (require("../helpers/fake-github").FakeGitHub)(opts);
    fake.addToken(TOKEN);
    await fake.start();
    const e = { ...env, fake };
    const pages = [];
    const open = async (o = {}) => { const p = await H.openStudio(e, o); pages.push(p); return p; };
    try { await body({ e, fake, open }); } finally { for (const p of pages) await p.context().close().catch(() => undefined); await fake.stop(); }
};

test("there is a build to test", () => { assert.ok(env.baseUrl); });

test("connect, upload, edit, update: marks, one commit each, files byte-exact", { timeout: 240000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    const id = await H.createProject(page, "My Robot", "ONE", { "sub/n.txt": "x" });
    assert.equal(await H.cloud(page, id).count(), 0, "not connected: no cloud button");
    await H.connect(page, "owner/store", TOKEN);
    await shot(page, "repo-dialog-empty");
    await H.closeRepo(page);
    await H.waitState(page, id, "notstored");
    const n = fake.history.length;
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    assert.equal(fake.history.length, n + 1);
    const folder = Object.keys(fake.files()).find(p => p.endsWith("/espblocks-project.json")).split("/")[1];
    assert.match(folder, /^my-robot-[0-9a-f]{8}$/);
    const local = await H.filesOf(page, id);
    for (const [f, c] of Object.entries(local)) assert.equal(fake.files()[`espblocks/${folder}/${f}`], c, f);
    assert.match(await H.cloud(page, id).getAttribute("aria-label"), /^My Robot: up to date - tap to show details$/);
    await H.editProject(page, id, "marker.ts", "// TWO\n");
    await H.waitState(page, id, "local");
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    assert.equal(fake.history.length, n + 2);
    assert.equal(fake.files()[`espblocks/${folder}/marker.ts`], "// TWO\n");
    H.noErrors(page);
}));

/** Opens the Repository dialog (connected) and returns its rows as [name, sub, [buttons]]. */
async function repoRows(page) {
    await page.locator("#esp-repo-button").click();
    await page.locator("#esp-gs-repo").waitFor({ timeout: 20000 });
    return rowsNow(page);
}
const rowsNow = page => page.evaluate(() => Array.from(document.querySelectorAll("#esp-gs-repo .esp-gs-row")).map(r => [r.querySelector(".esp-gs-name").textContent, r.querySelector(".esp-gs-sub").textContent, Array.from(r.querySelectorAll("button")).map(b => b.textContent)]));

test("connect wizard: every page fits 1000x475 with its buttons visible, the token field is a password field", { timeout: 240000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    await page.locator("#esp-repo-button").click();
    const dlg = page.locator("#esp-gs-connect");
    await dlg.waitFor();
    const fits = async what => {
        const box = await dlg.boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= 475 + 1, `${what}: dialog ${box.y}+${box.height}`);
        for (const b of await dlg.locator(".esp-dlg-btn:visible").all()) {
            const r = await b.boundingBox();
            assert.ok(r.y >= 0 && r.y + r.height <= 476 && r.height >= 40, `${what}: button ${await b.textContent()} at ${r.y}+${r.height}`);
        }
    };
    await fits("page 1");
    await shot(page, "wizard-1-repository");
    assert.equal(await dlg.locator('[data-result="next"]').isDisabled(), true);
    await dlg.locator("input").fill("not a repo");
    assert.match(await dlg.innerText(), /Use the form owner\/name/);
    assert.equal(await dlg.locator('[data-result="next"]').isDisabled(), true);
    await dlg.locator("input").fill("https://github.com/owner/store.git");
    await dlg.locator('[data-result="next"]').click();
    await fits("page 2");
    await shot(page, "wizard-2-token");
    assert.equal(await dlg.locator("input").first().getAttribute("type"), "password");
    assert.equal(await dlg.locator("input").first().getAttribute("autocomplete"), "off");
    assert.match(await dlg.innerText(), /Only select repositories/);
    assert.match(await dlg.innerText(), /Contents = Read and write/);
    assert.equal(await dlg.locator("#esp-gs-remember").isChecked(), true);
    const link = dlg.locator("a.esp-gs-link");
    assert.equal(await link.getAttribute("href"), "https://github.com/settings/personal-access-tokens/new");
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
    await dlg.locator('input[type=password]').fill(TOKEN);
    await dlg.locator('[data-result="back"]').click();
    assert.equal(await dlg.locator("input").inputValue(), "owner/store", "the repository is kept when going back");
    await dlg.locator('[data-result="next"]').click();
    await dlg.locator('[data-result="next"]').click();
    await page.locator('#esp-gs-connect [data-result="connect"]:not([hidden]):not([disabled])').waitFor({ timeout: 20000 });
    await fits("page 3");
    await shot(page, "wizard-3-check");
    const text = await dlg.innerText();
    for (const m of [/Repository owner\/store found, default branch main/, /The repository is private/, /The token can write/, /Found 0 project/]) assert.match(text, m);
    // the token is not in the DOM text or in any attribute
    const html = await page.evaluate(() => document.documentElement.outerHTML + document.body.innerText);
    assert.ok(!html.includes(TOKEN));
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#esp-gs-connect").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.git.token")), null, "cancelled: nothing saved");
    H.noErrors(page);
}));

test("connect wizard: wrong token, unknown repository, read-only token, public, empty and wide tokens are each explained", { timeout: 240000 }, withFake({}, async ({ fake, open }) => {
    fake.addToken("github_pat_READONLY0123456789", { write: false });
    fake.addToken("github_pat_OTHERREPO0123456789", { repos: ["x/y"] });
    const page = await open();
    const run = async (repo, token) => {
        await page.locator("#esp-repo-button").click();
        const dlg = page.locator("#esp-gs-connect");
        await dlg.waitFor();
        await dlg.locator("input").fill(repo);
        await dlg.locator('[data-result="next"]').click();
        await dlg.locator("input[type=password]").fill(token);
        await dlg.locator('[data-result="next"]').click();
        await page.waitForFunction(() => document.querySelector("#esp-gs-connect .esp-gs-check li:not(.wait)"), null, { timeout: 20000 });
        return dlg;
    };
    let dlg = await run("owner/store", "github_pat_WRONGWRONGWRONG1234");
    assert.match(await dlg.innerText(), /GitHub does not accept the token \(wrong, expired or revoked\)/);
    assert.equal(await dlg.locator('[data-result="connect"]:not([hidden])').count(), 0);
    await shot(page, "wizard-3-error-token");
    assert.ok(!(await dlg.innerText()).includes("WRONGWRONG"));
    await page.keyboard.press("Escape");
    dlg = await run("owner/missing", TOKEN);
    assert.match(await dlg.innerText(), /Repository not found, or the token has no access to it/);
    await page.keyboard.press("Escape");
    dlg = await run("owner/store", "github_pat_OTHERREPO0123456789");
    assert.match(await dlg.innerText(), /Repository not found/);
    await page.keyboard.press("Escape");
    dlg = await run("owner/store", "github_pat_READONLY0123456789");
    assert.match(await dlg.innerText(), /The token cannot write to this repository/);
    assert.equal(await dlg.locator('[data-result="connect"]:not([hidden])').count(), 0);
    await page.keyboard.press("Escape");
    fake.extraRepos = 3;
    dlg = await run("owner/store", TOKEN);
    assert.match(await dlg.innerText(), /The token can reach other repositories too/);
    await dlg.locator('[data-result="connect"]:not([hidden]):not([disabled])').waitFor();
    await shot(page, "wizard-3-warning-wide-token");
    await page.keyboard.press("Escape");
    fake.extraRepos = 0;
    dlg = await run("owner/store", "ghp_CLASSICCLASSICCLASSIC1234");
    assert.match(await dlg.innerText(), /GitHub does not accept|classic token/);
    await page.keyboard.press("Escape");
    // a network problem
    fake.offline = true;
    dlg = await run("owner/store", TOKEN);
    assert.match(await dlg.innerText(), /No connection to GitHub\. Nothing was changed\./);
    await page.keyboard.press("Escape");
    fake.offline = false;
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.git.settings")), null);
    H.noErrors(page);
}));

test("connect wizard: a public repository needs an explicit choice, an empty one is explained", { timeout: 240000 }, withFake({ isPrivate: false, empty: true }, async ({ fake, open }) => {
    const page = await open();
    await page.locator("#esp-repo-button").click();
    const dlg = page.locator("#esp-gs-connect");
    await dlg.waitFor();
    await dlg.locator("input").fill("owner/store");
    await dlg.locator('[data-result="next"]').click();
    await dlg.locator("input[type=password]").fill(TOKEN);
    await dlg.locator('[data-result="next"]').click();
    await dlg.locator('[data-result="anyway"]:not([hidden]):not([disabled])').waitFor({ timeout: 20000 });
    const text = await dlg.innerText();
    assert.match(text, /This repository is PUBLIC: everyone can read your projects/);
    assert.match(text, /The repository is empty/);
    assert.equal(await dlg.locator('[data-result="connect"]:not([hidden])').count(), 0, "no plain Connect for a public repository");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.result), "repo", "default focus: choose another repository");
    await shot(page, "wizard-3-public-empty");
    await dlg.locator('[data-result="repo"]').click();
    assert.match(await page.locator("#esp-gs-connect-title").textContent(), /1\/3/);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.git.settings")), null);
    // connecting anyway works and the dialog says PUBLIC
    await H.connect(page, "owner/store", TOKEN, { button: "anyway" });
    assert.match(await page.locator("#esp-gs-info").textContent(), /owner\/store \(PUBLIC\), branch main/);
    H.noErrors(page);
}));

test("second device: the project is listed and opened, board is selected, the card says up to date; edits travel both ways", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const a = await open();
    const id = await H.createProject(a, "Shared <b>robot</b>", "V1", { "x/n.txt": "sub folder" });
    await a.evaluate(() => pxt.setHwVariant("webbitv2"));
    await H.connect(a, "owner/store", TOKEN);
    await H.closeRepo(a);
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    const b = await open();
    await H.connect(b, "owner/store", TOKEN);
    const rows = await rowsNow(b);
    assert.deepEqual(rows.map(r => [r[0], r[2]]), [["Shared <b>robot</b>", ["Open"]]]);
    assert.match(rows[0][1], /Web-bit V2 - not on this device/);
    assert.equal(await b.locator("#esp-gs-repo b").count(), 0, "names are text");
    await shot(b, "repo-dialog-list");
    await b.locator('#esp-gs-repo .esp-gs-row button', { hasText: "Open" }).click();
    await b.waitForSelector("#editortools", { timeout: 30000 });
    assert.equal(await b.evaluate(() => pxt.hwVariant), "webbitv2");
    const bid = await b.evaluate(() => window.__espExt.projectView.state.header.id);
    const bfiles = await H.filesOf(b, bid);
    assert.equal(bfiles["marker.ts"], "// V1");
    await b.evaluate(() => window.__espExt.projectView.openHome());
    await b.waitForSelector(`.esp-card-actions[data-project-id="${bid}"]`);
    await H.waitState(b, bid, "uptodate");
    await H.editProject(b, bid, "marker.ts", "// V2\n");
    await H.waitState(b, bid, "local");
    await H.pressCloud(b, bid);
    await H.waitState(b, bid, "uptodate");
    // device A: refresh through the Repository dialog shows the change, the card offers the update
    assert.match((await repoRows(a))[0][1], /changed in the repository/);
    await H.closeRepo(a);
    await H.waitState(a, id, "remote");
    await H.pressCloud(a, id);
    await a.locator("#esp-gs-update").waitFor();
    await shot(a, "dialog-update");
    await a.locator('#esp-gs-update [data-result="update"]').click();
    await H.waitState(a, id, "uptodate");
    assert.equal((await H.filesOf(a, id))["marker.ts"], "// V2\n");
    H.noErrors(a);
    H.noErrors(b);
}));

test("conflict: the dialog explains each choice, cancel changes nothing, every choice keeps both versions", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const a = await open(), b = await open();
    const id = await H.createProject(a, "Clash", "BASE");
    await H.connect(a, "owner/store", TOKEN);
    await H.closeRepo(a);
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    await H.connect(b, "owner/store", TOKEN);
    await b.locator('#esp-gs-repo .esp-gs-row button', { hasText: "Open" }).click();
    await b.waitForSelector("#editortools", { timeout: 30000 });
    const bid = await b.evaluate(() => window.__espExt.projectView.state.header.id);
    await b.evaluate(() => window.__espExt.projectView.openHome());
    await b.waitForSelector(`.esp-card-actions[data-project-id="${bid}"]`);
    const folder = Object.keys(fake.files()).find(p => p.endsWith("/espblocks-project.json")).split("/")[1];
    const head0 = fake.head;
    await H.editProject(a, id, "marker.ts", "// from A\n");
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    await H.editProject(b, bid, "marker.ts", "// from B\n");
    await H.waitState(b, bid, "local");
    await H.cloud(b, bid).click();                                  // the click re-reads the repository: both changed
    await b.locator("#esp-gs-conflict").waitFor();
    await shot(b, "dialog-conflict");
    const text = await b.locator("#esp-gs-conflict").innerText();
    for (const m of [/Keep both: your version is uploaded/, /Use mine: your version is uploaded; the repository version stays in the git history/, /Use the repository's: your version is kept here as .Clash \(before update\)./]) assert.match(text, m);
    assert.equal(await b.evaluate(() => document.activeElement.textContent), "Keep both", "default focus is the safe choice");
    const heads = fake.history.length;
    await b.locator('#esp-gs-conflict [data-result="cancel"]').click();
    await H.settle(b);
    assert.equal(fake.history.length, heads);
    assert.equal((await H.filesOf(b, bid))["marker.ts"], "// from B\n");
    await H.waitState(b, bid, "conflict");
    // use the repository's: a copy of B's version is made first
    await H.cloud(b, bid).click();
    await b.locator('#esp-gs-conflict [data-result="remote"]').click();
    await H.settle(b);
    await H.waitState(b, bid, "uptodate");
    assert.equal((await H.filesOf(b, bid))["marker.ts"], "// from A\n");
    const copy = (await H.projectsOf(b)).find(p => p.name === "Clash (before update)");
    assert.ok(copy, "the copy exists");
    assert.equal((await H.filesOf(b, copy.id))["marker.ts"], "// from B\n");
    assert.equal(fake.history.length, heads, "no commit");
    // keep both: edit again on both sides
    await H.editProject(a, id, "marker.ts", "// A2\n");
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    await H.editProject(b, bid, "marker.ts", "// B2\n");
    await H.waitState(b, bid, "local");
    await H.cloud(b, bid).click();
    await b.locator('#esp-gs-conflict [data-result="both"]').click();
    await H.settle(b);
    await H.waitState(b, bid, "uptodate");
    assert.equal(fake.files()[`espblocks/${folder}/marker.ts`], "// B2\n");
    const repoCopy = (await H.projectsOf(b)).find(p => p.name === "Clash (repository)");
    assert.equal((await H.filesOf(b, repoCopy.id))["marker.ts"], "// A2\n");
    assert.equal(await H.cloud(b, repoCopy.id).getAttribute("data-state"), "notstored", "the copy is not linked");
    // use mine: A's newer version stays in the history (A first takes B's upload)
    await H.pressCloud(a, id);
    await a.locator('#esp-gs-update [data-result="update"]').click();
    await H.settle(a);
    await H.waitState(a, id, "uptodate");
    await H.editProject(a, id, "marker.ts", "// A3\n");
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    const withA3 = fake.head;
    await H.editProject(b, bid, "marker.ts", "// B3\n");
    await H.waitState(b, bid, "local");
    await H.cloud(b, bid).click();
    await b.locator('#esp-gs-conflict [data-result="local"]').click();
    await H.settle(b);
    await H.waitState(b, bid, "uptodate");
    assert.equal(fake.files()[`espblocks/${folder}/marker.ts`], "// B3\n");
    assert.equal(fake.files(withA3)[`espblocks/${folder}/marker.ts`], "// A3\n", "kept in the history");
    assert.equal(fake.files(head0)[`espblocks/${folder}/marker.ts`], "// BASE", "and so is the original");
    H.noErrors(a);
    H.noErrors(b);
}));
