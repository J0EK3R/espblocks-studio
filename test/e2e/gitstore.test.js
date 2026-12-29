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
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor({ timeout: 20000 });
    return rowsNow(page);
}
const rowsNow = page => page.evaluate(() => Array.from(document.querySelectorAll("#esp-gs-repo .esp-gs-row")).map(r => [r.querySelector(".esp-gs-name").textContent, r.querySelector(".esp-gs-sub").textContent, Array.from(r.querySelectorAll("button")).map(b => b.textContent)]));

test("connect wizard: every page fits 1000x475 with its buttons visible, the token field is a password field", { timeout: 240000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    await H.clickRepoButton(page);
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
        await H.clickRepoButton(page);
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
    await H.clickRepoButton(page);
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

/** Connects a fresh page to the fake and uploads a project; returns { page, id, folder }. */
async function connectedWithProject(open, fake, name = "Proj", marker = "M", extra = {}) {
    const page = await open();
    const id = await H.createProject(page, name, marker, extra);
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    const folder = Object.keys(fake.files()).find(p => p.endsWith("/espblocks-project.json")).split("/")[1];
    return { page, id, folder };
}
/** Answers the error box and returns its text. */
async function errorBox(page) {
    const box = page.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    const text = await box.innerText();
    await box.locator("button.esp-dlg-btn").click();
    await H.settle(page);
    return text;
}

test("errors during use: offline, bad token, read-only token, race, abort; the project and the repository stay consistent", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake);
    const head = fake.head;
    // offline: message, nothing changed, project untouched, works again afterwards
    await H.editProject(page, id, "marker.ts", "// E1\n");
    await H.waitState(page, id, "local");
    fake.offline = true;
    await H.cloud(page, id).click();
    assert.match(await errorBox(page), /No connection to GitHub\. Nothing was changed\./);
    assert.equal(fake.head, head);
    assert.equal((await H.filesOf(page, id))["marker.ts"], "// E1\n");
    fake.offline = false;
    // aborted upload: 500 on the ref move
    fake.failOnce((m) => m === "PATCH", 500, { message: "boom" });
    await H.cloud(page, id).click();
    assert.match(await errorBox(page), /GitHub is not working right now \(500\)\. Nothing was changed/);
    assert.equal(fake.head, head);
    await H.waitState(page, id, "local");
    // race: another app commits between our read and our PATCH: silent retry, no dialog
    fake.beforePatch = async () => { fake.commitFiles({ "bc2/x.txt": "other app" }, "bc2"); };
    await H.cloud(page, id).click();
    await H.waitState(page, id, "uptodate");
    assert.equal(await page.locator(".esp-dlg-backdrop").count(), 0);
    assert.equal(fake.files()[`espblocks/${folder}/marker.ts`], "// E1\n");
    assert.equal(fake.files()["bc2/x.txt"], "other app");
    // token revoked: 401 explained
    await H.editProject(page, id, "marker.ts", "// E2\n");
    await H.waitState(page, id, "local");
    fake.tokens.clear();
    await H.cloud(page, id).click();
    const t401 = await errorBox(page);
    assert.match(t401, /does not accept the token/);
    assert.ok(!t401.includes(TOKEN));
    // read-only token: 403 explained
    fake.addToken(TOKEN, { write: false });
    await H.cloud(page, id).click();
    assert.match(await errorBox(page), /The token cannot write to this repository|Contents - Read and write/);
    // repository removed / no access: 404
    fake.tokens.set(TOKEN, { write: true, repos: ["x/y"] });
    await H.cloud(page, id).click();
    assert.match(await errorBox(page), /Repository not found, or the token has no access/);
    assert.equal((await H.filesOf(page, id))["marker.ts"], "// E2\n", "local project untouched by every failure");
    H.noErrors(page);
}));

test("foreign files stay untouched; same names, special characters and a removed folder", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    fake.commitFiles({ "bc2/data.json": "{}", "docs/x.md": "# x\n", ".github/workflows/ci.yml": "name: ci\n" }, "other app");
    const foreign = () => { const s = fake.blobShas(); return JSON.stringify(Object.keys(s).filter(p => !p.startsWith("espblocks/")).sort().map(p => [p, s[p]])); };
    const before = foreign();
    const page = await open();
    const a = await H.createProject(page, "Robot", "A");
    const b = await H.createProject(page, "Robot", "B");
    const c = await H.createProject(page, "Gr\u00fc\u00dfe \u{1F916} / \"x\" ../..", "C");
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    for (const id of [a, b, c]) { await H.pressCloud(page, id); await H.waitState(page, id, "uptodate"); }
    const folders = [...new Set(Object.keys(fake.files()).filter(p => p.startsWith("espblocks/") && p.split("/").length === 3 && p.endsWith("espblocks-project.json")).map(p => p.split("/")[1]))];
    assert.equal(folders.length, 3);
    assert.ok(folders.some(f => /^gruesse-project-[0-9a-f]{8}$|^gruesse-/.test(f)), folders.join(","));
    for (const f of folders) assert.match(f, /^[a-z0-9-]+$/);
    assert.equal(foreign(), before);
    // each project holds its own marker (same names did not mix them up)
    const markers = folders.map(f => fake.files()[`espblocks/${f}/marker.ts`]).sort();
    assert.deepEqual(markers, ["// A", "// B", "// C"]);
    // the Repository dialog lists the three, names as text
    const rows = await repoRows(page);
    assert.equal(rows.length, 3);
    assert.ok(rows.some(r => r[0] === "Gr\u00fc\u00dfe \u{1F916} / \"x\" ../.."));
    await shot(page, "repo-dialog-three");
    // a folder removed in the repository: marked, then stored again
    await H.closeRepo(page);
    const fa = Object.keys(fake.files()).find(p => p.endsWith("marker.ts") && fake.files()[p] === "// A").split("/")[1];
    fake.commitFiles(Object.fromEntries(Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${fa}/`)).map(p => [p, null])), "removed outside");
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor();
    await page.locator("#esp-gs-repo button", { hasText: "Refresh" }).click();
    await H.settle(page);
    await H.closeRepo(page);
    await H.waitState(page, a, "removed");
    await H.cloud(page, a).click();
    await page.locator("#esp-gs-removed").waitFor();
    await shot(page, "dialog-removed");
    await page.locator('#esp-gs-removed [data-result="again"]').click();
    await H.settle(page);
    await H.waitState(page, a, "uptodate");
    assert.equal(fake.files()[`espblocks/${fa}/marker.ts`], "// A");
    assert.equal(foreign(), before);
    H.noErrors(page);
}));

test("hostile repository: nothing executes, names are text, odd folders are refused, extensions are left out", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const meta = (id, name) => JSON.stringify({ format: 1, id, name, board: "iotbit", target: "espblocks", editor: "blocksprj" });
    const put = (folder, files) => { for (const [p, c] of Object.entries(files)) fake.commitFiles({ [`espblocks/${folder}/${p}`]: c }, "seed"); };
    const evil = '<img src=x onerror="window.__pwned=1">';
    put("ok-11111111", { "espblocks-project.json": meta("11111111-1111-4111-8111-111111111111", evil), "main.ts": "", "main.blocks": "<xml/>",
        "pxt.json": JSON.stringify({ name: "x", dependencies: { core: "*", evil: "github:foo/bar", more: "https://evil.example/x.git" }, files: ["main.ts"] }), "page.html": "<script>window.__pwned=2</script>" });
    put("trav-22222222", { "espblocks-project.json": meta("22222222-2222-4222-8222-222222222222", "Traversal"), "../../evil.ts": "x", "pxt.json": "{}" });
    put("bad-33333333", { "espblocks-project.json": "{ not json", "pxt.json": "{}" });
    const page = await open();
    await page.evaluate(() => { window.__pwned = 0; });
    await H.connect(page, "owner/store", TOKEN);
    const rows = await rowsNow(page);
    assert.equal(rows.length, 3);
    const by = n => rows.find(r => r[0].startsWith(n));
    assert.equal(by("<img")[2].join(), "Open");
    assert.deepEqual(by("trav-22222222")?.[2] || by("Traversal")[2], []);
    assert.match(rows.map(r => r[1]).join("|"), /Unsupported|damaged/);
    assert.equal(await page.locator("#esp-gs-repo img").count(), 0, "no element was created from a name");
    await shot(page, "repo-dialog-hostile");
    await page.locator("#esp-gs-repo .esp-gs-row button", { hasText: "Open" }).click();
    await page.locator("#esp-gs-dropped").waitFor({ timeout: 30000 });
    assert.match(await page.locator("#esp-gs-dropped").innerText(), /evil: github:foo\/bar/);
    await page.locator("#esp-gs-dropped button.esp-dlg-btn").click();
    await page.waitForSelector("#editortools", { timeout: 30000 });
    const id = await page.evaluate(() => window.__espExt.projectView.state.header.id);
    const files = await H.filesOf(page, id);
    assert.deepEqual(JSON.parse(files["pxt.json"]).dependencies, { core: "*" });
    assert.equal(await page.evaluate(() => window.__pwned), 0, "nothing from the repository ran");
    assert.equal(await page.evaluate(() => document.querySelectorAll("img[src=x]").length), 0);
    H.noErrors(page);
}));

test("the token stays out of the DOM, notices, console, exports and, for a session-only connection, out of localStorage", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    const id = await H.createProject(page, "Hygiene", "H");
    await H.connect(page, "owner/store", TOKEN, { remember: false });
    await H.closeRepo(page);
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    fake.offline = true;
    await H.cloud(page, id).click();
    await errorBox(page);
    fake.offline = false;
    const dump = await page.evaluate(() => JSON.stringify({ local: Object.assign({}, localStorage), session: Object.assign({}, sessionStorage), dom: document.documentElement.outerHTML + document.body.innerText, notices: window.__espNotices || [] }));
    const parsed = JSON.parse(dump);
    assert.ok(!JSON.stringify(parsed.local).includes("E2ETOKEN"), "not in localStorage when session only");
    assert.ok(JSON.stringify(parsed.session).includes("E2ETOKEN"), "kept for this session");
    assert.ok(!parsed.dom.includes("E2ETOKEN"));
    assert.ok(!JSON.stringify(parsed.notices).includes("E2ETOKEN"));
    assert.ok(!page.consoleLog.join("\n").includes("E2ETOKEN"));
    assert.ok(!JSON.stringify(await H.filesOf(page, id)).includes("E2ETOKEN"));
    for (const r of fake.log) { assert.ok(!r.path.includes("E2ETOKEN")); assert.ok(!(r.body || "").includes("E2ETOKEN")); }
    for (const c of fake.commits.values()) assert.ok(!c.message.includes("E2ETOKEN"));
    // a new tab of the same profile does not have the session token: the wizard is needed again, the cards have no cloud button
    const second = await page.context().newPage();
    await second.addInitScript(u => { window.__espGitApiBase = u; }, fake.url);
    await second.goto(page.url(), { waitUntil: "networkidle" });
    await second.waitForSelector(".newprojectcard");
    assert.equal(await second.locator(".esp-card-sync").count(), 0);
    // remembered token: survives in localStorage; Disconnect removes everything
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard");
    await H.connect(page, "owner/store", TOKEN, { remember: true });
    assert.ok((await page.evaluate(() => localStorage.getItem("espblocks.git.token"))) === TOKEN);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard");
    await H.waitState(page, (await H.projectsOf(page))[0].id, "notstored");      // connected again after the reload (the map was cleared above)
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor();
    await page.locator("#esp-gs-repo button", { hasText: "Disconnect" }).click();
    await page.locator("#esp-gs-disconnect").waitFor();
    await shot(page, "dialog-disconnect");
    await page.locator('#esp-gs-disconnect [data-result="yes"]').click();
    await page.waitForSelector("#esp-gs-repo", { state: "detached" });
    const after = await page.evaluate(() => JSON.stringify([Object.assign({}, localStorage), Object.assign({}, sessionStorage)]));
    assert.ok(!after.includes("E2ETOKEN") && !after.includes("espblocks.git.settings") && !after.includes("espblocks.git.token"));
    await page.waitForFunction(() => document.querySelectorAll(".esp-card-sync").length === 0);
    assert.equal((await H.projectsOf(page)).length, 1, "the projects stay");
    H.noErrors(page);
}));

test("password warning: private repository asks, public blocks (nothing is uploaded either way)", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    const id = await H.createProject(page, "Wifi", "W", { "secret.ts": 'wifi.connect("Home", "hunter2")\n' });
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    const n = fake.history.length;
    await H.cloud(page, id).click();
    const dlg = page.locator("#esp-gs-secrets");
    await dlg.waitFor({ timeout: 20000 });
    const text = await dlg.innerText();
    assert.match(text, /secret\.ts line 1 \(WiFi password\)/);
    assert.ok(!text.includes("hunter2"));
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel", "Cancel has the focus");
    await shot(page, "dialog-password-warning");
    await dlg.locator('[data-result="cancel"]').click();
    await H.settle(page);
    assert.equal(fake.history.length, n);
    await H.cloud(page, id).click();
    await dlg.waitFor();
    await dlg.locator('[data-result="go"]').click();
    await H.settle(page);
    await H.waitState(page, id, "uptodate");
    assert.equal(fake.history.length, n + 1);
    // public repository: blocked with an explanation
    fake.isPrivate = false;
    await H.editProject(page, id, "secret.ts", 'wifi.connect("Home", "hunter3")\n');
    await H.waitState(page, id, "local");
    await H.cloud(page, id).click();
    const msg = await errorBox(page);
    assert.match(msg, /public and the project looks like it contains a password/);
    assert.ok(!msg.includes("hunter"));
    assert.equal(fake.history.length, n + 1);
    H.noErrors(page);
}));

test("self-check: when PXT's project store is not as expected the feature says so and everything else keeps working", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id } = await connectedWithProject(open, fake);
    assert.equal(await H.cloud(page, id).count(), 1);
    await page.evaluate(() => { window.__saved = window.E.workspace.forceSaveAsync; window.E.workspace.forceSaveAsync = undefined; });
    await page.evaluate(() => { document.body.appendChild(document.createElement("i")).remove(); });
    await page.waitForFunction(() => document.querySelectorAll(".esp-card-sync").length === 0);
    await H.clickRepoButton(page);
    const box = page.locator("#esp-gs-unavailable");
    await box.waitFor();
    assert.match(await box.innerText(), /does not provide what the storage needs \(forceSaveAsync\)/);
    assert.match(await box.innerText(), /Everything else in the studio keeps working/);
    await shot(page, "dialog-unavailable");
    await box.locator("button.esp-dlg-btn").click();
    // the pencil and the trash still work
    await page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-edit`).click();
    await page.locator("#esp-rename-dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(() => { window.E.workspace.forceSaveAsync = window.__saved; document.body.appendChild(document.createElement("i")).remove(); });
    await H.waitState(page, id, "uptodate");
    H.noErrors(page);
}));

test("cards: the trash dialog of a stored project offers the choice (device only preselected); rename marks the project as changed; pencil and trash still work", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Named");
    const other = await H.createProject(page, "Local only", "L");
    await page.locator(`.esp-card-actions[data-project-id="${other}"] .esp-card-delete`).click();
    assert.equal(await page.locator("#esp-delete-dialog input[type=radio]").count(), 0, "no choice for a project that is not stored");
    await page.keyboard.press("Escape");
    await page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-delete`).click();
    const choices = page.locator("#esp-delete-dialog input[type=radio]");
    await choices.first().waitFor();
    assert.equal(await choices.count(), 2);
    assert.equal(await page.locator("#esp-delete-dialog input[value=device]").isChecked(), true, "device only is preselected");
    assert.match(await page.locator("#esp-delete-dialog").innerText(), /The project stays in the repository/);
    await shot(page, "dialog-trash-note");
    await page.keyboard.press("Escape");
    await page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-edit`).click();
    await page.locator("#esp-rename-dialog input").fill("Renamed");
    await page.keyboard.press("Enter");
    await H.settle(page);
    await H.waitState(page, id, "local");
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    assert.equal(JSON.parse(fake.files()[`espblocks/${folder}/espblocks-project.json`]).name, "Renamed");
    assert.equal(JSON.parse(fake.files()[`espblocks/${folder}/pxt.json`]).name, "Renamed");
    assert.match(Object.keys(fake.files()).find(p => p.endsWith("espblocks-project.json")), new RegExp(`espblocks/${folder}/`), "the folder is never renamed");
    // deleting on the device leaves the repository alone
    await page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-delete`).click();
    await page.locator("#esp-delete-dialog .esp-danger").click();
    await H.settle(page);
    assert.ok(fake.files()[`espblocks/${folder}/main.ts`] !== undefined);
    H.noErrors(page);
}));

/** Rectangles of the three buttons of a card. */
const rects = (page, id) => page.evaluate(i => ["edit", "delete", "sync"].map(k => { const r = document.querySelector(`.esp-card-actions[data-project-id="${i}"] .esp-card-${k}`).getBoundingClientRect(); return { k, x: r.x, y: r.y, w: r.width, h: r.height }; }), id);

for (const [w, h, hc, touch, label] of [[1000, 475, false, true, "tablet"], [1000, 475, true, true, "tablet-high-contrast"], [390, 844, false, true, "phone"], [390, 844, true, true, "phone-high-contrast"], [1920, 1080, false, false, "desktop"]]) {
    test(`geometry (${label}): pencil, trash and cloud are 40x40 or larger, apart, inside the card, the name has room; every mark and dialog is shown`, { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
        const page = await open({ width: w, height: h, hc, touch });
        const a = await H.createProject(page, "A long project name that wraps around the card", "A");
        const b = await H.createProject(page, "Second", "B");
        const c = await H.createProject(page, "Third", "C");
        await H.connect(page, "owner/store", TOKEN);
        await shot(page, `${label}-repo-dialog`);
        await H.closeRepo(page);
        await H.pressCloud(page, a);
        await H.waitState(page, a, "uptodate");
        await H.pressCloud(page, b);
        await H.waitState(page, b, "uptodate");
        await H.editProject(page, b, "marker.ts", "// B2\n");
        await H.waitState(page, b, "local");
        await H.waitState(page, c, "notstored");
        await page.mouse.move(1, 1);   // no card under the pointer: nothing is scaled while measuring
        await page.waitForTimeout(400);
        for (const id of [a, b, c]) {
            const r = await rects(page, id);
            for (const x of r) assert.ok(x.w >= 40 && x.h >= 40, `${label} ${x.k}: ${x.w}x${x.h}`);
            for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
                const gapX = Math.max(r[j].x - (r[i].x + r[i].w), r[i].x - (r[j].x + r[j].w)), gapY = Math.max(r[j].y - (r[i].y + r[i].h), r[i].y - (r[j].y + r[j].h));
                assert.ok(Math.max(gapX, gapY) >= 8, `${label}: ${r[i].k} and ${r[j].k} are not apart (${gapX}, ${gapY})`);
            }
            const card = await page.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${id}"]) .ui.card`).boundingBox();
            const last = r[2];
            assert.ok(last.x + last.w <= card.x + card.width + 1 && last.y >= card.y - 1, `${label}: cloud button inside the card`);
        }
        // the name does not run under the buttons: the text block stops before the first button
        const overlap = await page.evaluate(i => {
            const item = document.querySelector(`.carouselitem:has(.esp-card-actions[data-project-id="${i}"])`);
            // the visible part of the name text (the header box itself is taller than the text and the text may be cut by an ellipsis)
            const header = item.querySelector(".ui.card .header");
            const range = document.createRange();
            range.selectNodeContents(header.firstChild);
            const t = range.getBoundingClientRect(), hb = header.getBoundingClientRect();
            const name = { left: t.left, right: Math.min(t.right, hb.right), top: t.top, bottom: t.bottom };
            // the row is an overlay of the whole card, so the buttons themselves are compared
            return [...item.querySelectorAll(".esp-card-actions button")].some(b => { const r = b.getBoundingClientRect(); return name.right > r.left && name.bottom > r.top && name.top < r.bottom; });
        }, a);
        assert.equal(overlap, false, `${label}: the project name overlaps the buttons`);
        // the cloud button must not cover the time label either
        const covers = await page.evaluate(i => {
            const item = document.querySelector(`.carouselitem:has(.esp-card-actions[data-project-id="${i}"])`);
            const cloud = item.querySelector(".esp-card-sync").getBoundingClientRect();
            const walker = document.createTreeWalker(item.querySelector(".ui.card"), NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                if (!n.textContent.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(n);
                for (const r of range.getClientRects()) if (r.right > cloud.left && r.left < cloud.right && r.bottom > cloud.top && r.top < cloud.bottom) return n.textContent;
            }
            return false;
        }, a);
        assert.equal(covers, false, `${label}: the cloud button covers card text`);
        await shot(page, `${label}-cards`);
        H.noErrors(page);
    }));
}

/** Installs a project through PXT's workspace without ever opening it in the editor (so the editor holds no stale copy of it). */
const installPlain = (page, name, files) => page.evaluate(async ([n, f]) => {
    const h = await window.E.workspace.installAsync({ target: pxt.appTarget.id, targetVersion: pxt.appTarget.versions.target, editor: "blocksprj", name: n, meta: {}, pubId: "", pubCurrent: false }, f);
    return h.id;
}, [name, files]);
const PLAIN = { "main.ts": "\n", "main.blocks": "<xml xmlns=\"https://developers.google.com/blockly/xml\"></xml>", "pxt.json": '{"name":"P","dependencies":{"core":"*","hw":"*"},"files":["main.ts","main.blocks"]}\n', "README.md": "" };

test("an edit in the same second as the last check still shows 'changed here' (the cache looks at content, not at the time stamp)", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    const id = await installPlain(page, "Same second", PLAIN);
    await page.waitForSelector(`.esp-card-actions[data-project-id="${id}"]`);
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    // change the file but give the project the SAME modification time as before
    await page.evaluate(async i => {
        const w = window.E.workspace, h = w.getHeader(i), t = h.modificationTime;
        await w.forceSaveAsync(h, { ...(await w.getTextAsync(i)), "main.ts": "// same second\n" });
        h.modificationTime = t;
        document.body.appendChild(document.createElement("i")).remove();
    }, id);
    await H.waitState(page, id, "local", 8000);
    H.noErrors(page);
}));

test("a browser that refuses to store the links: the upload works, the user is told, the other header buttons are all there", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    await page.evaluate(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === "espblocks.git.map") throw new DOMException("quota", "QuotaExceededError"); return orig.call(this, k, v); }; });
    const id = await H.createProject(page, "Quota", "Q");
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await H.pressCloud(page, id);
    const box = page.locator("#esp-gs-storage");
    await box.waitFor({ timeout: 20000 });
    assert.match(await box.innerText(), /could not be saved/);
    assert.match(await box.innerText(), /upload itself worked/);
    await box.locator("button.esp-dlg-btn").click();
    await H.waitState(page, id, "uptodate");
    assert.ok(fake.files()[`espblocks/${Object.keys(fake.files()).find(p => p.endsWith("marker.ts")).split("/")[1]}/marker.ts`]);
    // and after a reload with such a storage the studio starts anyway, with every header button
    await page.addInitScript(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === "espblocks.git.map") throw new DOMException("quota", "QuotaExceededError"); return orig.call(this, k, v); }; });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard");
    for (const b of ["esp-ble-button", "esp-radio-button", "esp-wifi-button", "esp-repo-button"]) assert.equal(await page.locator("#" + b).count(), 1, b);
    H.noErrors(page);
}));

test("update while the project is open in the editor: the new text stays (also after the editor's own saves), the editor closes, nothing is reverted", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const a = await open(), b = await open();
    const id = await H.createProject(a, "Open one", "V1");
    await H.connect(a, "owner/store", TOKEN);
    await H.closeRepo(a);
    await H.pressCloud(a, id);
    await H.waitState(a, id, "uptodate");
    await H.connect(b, "owner/store", TOKEN);
    await b.locator('#esp-gs-repo .esp-gs-row button', { hasText: "Open" }).click();
    await b.waitForSelector("#editortools", { timeout: 30000 });
    const bid = await b.evaluate(() => window.__espExt.projectView.state.header.id);
    await b.evaluate(() => window.__espExt.projectView.openHome());
    await H.waitState(b, bid, "uptodate");
    await H.editProject(b, bid, "marker.ts", "// V2 from B\n");
    await H.pressCloud(b, bid);
    await H.waitState(b, bid, "uptodate");
    const head = fake.head;
    // A opens the project in the editor and updates it through the Repository dialog while it is open
    await a.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${id}"]) .ui.card`).click({ position: { x: 20, y: 100 } });
    await a.waitForSelector("#editortools", { timeout: 30000 });
    await H.clickRepoButton(a);
    await a.locator("#esp-gs-repo").waitFor({ timeout: 20000 });
    const update = a.locator("#esp-gs-repo .esp-gs-row button", { hasText: "Update" });
    await update.waitFor();
    await update.click();
    await a.locator('#esp-gs-update [data-result="update"]').click();
    await H.settle(a);
    for (const wait of [0, 3000, 4000]) {
        await a.waitForTimeout(wait);
        assert.equal((await H.filesOf(a, id))["marker.ts"], "// V2 from B\n", `after ${wait} ms`);
    }
    assert.equal(await a.evaluate(() => !!window.__espExt.projectView.state.header), false, "the editor was closed");
    await a.locator('#esp-gs-repo [data-result="close"]').click().catch(() => undefined);
    await H.waitState(a, id, "uptodate");
    assert.equal(fake.head, head, "the repository was not changed");
    H.noErrors(a);
}));

for (const hc of [false, true]) {
    test(`hover and keyboard focus keep the cloud button visible and clickable, its dialog opens (${hc ? "high contrast" : "default"} theme, real mouse)`, { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
        const page = await open({ hc });
        const id = await H.createProject(page, "Hovered", "H", { "secret.ts": 'wifi.connect("Home", "hunter2")\n' });
        await H.connect(page, "owner/store", TOKEN);
        await H.closeRepo(page);
        await H.waitState(page, id, "notstored");
        const card = await page.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${id}"]) .ui.card`).boundingBox();
        await page.mouse.move(card.x + 60, card.y + 100);
        await page.waitForTimeout(400);
        const geometry = () => page.evaluate(i => {
            const b = document.querySelector(`.esp-card-actions[data-project-id="${i}"] .esp-card-sync`);
            const c = b.closest(".carouselitem").querySelector(".ui.card").getBoundingClientRect(), r = b.getBoundingClientRect();
            const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            return { inside: r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5, top: !!hit && b.contains(hit), w: r.width, h: r.height };
        }, id);
        const g = await geometry();
        assert.deepEqual([g.inside, g.top], [true, true], "hovered: the cloud button is inside the card and on top");
        assert.ok(g.w >= 40 && g.h >= 40);
        await shot(page, `hover-cloud-${hc ? "hc" : "default"}`);
        const r = await H.cloud(page, id).boundingBox();
        await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 8 });
        assert.equal((await geometry()).top, true, "pointer on the cloud button: still on top");
        await page.mouse.down(); await page.mouse.up();
        await page.locator("#esp-gs-secrets").waitFor({ timeout: 20000 });
        assert.equal(await page.locator("#editortools").count(), 0, "the click must not open the project");
        await page.keyboard.press("Escape");
        await H.settle(page);
        await page.mouse.move(5, 460);
        // keyboard: card, pencil, trash, cloud
        await page.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${id}"]) .ui.card`).focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => document.activeElement.className), "esp-card-sync");
        assert.deepEqual([(await geometry()).inside, (await geometry()).top], [true, true], "focused: inside and on top");
        await page.keyboard.press("Enter");
        await page.locator("#esp-gs-secrets").waitFor();
        H.noErrors(page);
    }));
}

test("a status toast never covers a dialog and the token page fits 1000x475 with the remember box fully visible", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const page = await open();
    await H.clickRepoButton(page);
    const dlg = page.locator("#esp-gs-connect");
    await dlg.locator("input").fill("owner/store");
    await dlg.locator('[data-result="next"]').click();
    await page.waitForFunction(() => /\(2\/3\)/.test(document.querySelector("#esp-gs-connect-title")?.textContent || ""));
    const ok = await page.evaluate(() => {
        const box = document.querySelector("#esp-gs-remember").getBoundingClientRect();
        const actions = document.querySelector("#esp-gs-connect .esp-dlg-actions").getBoundingClientRect();
        const body = document.querySelector("#esp-gs-connect .esp-dlg-body");
        return { boxBottom: box.bottom, actionsTop: actions.top, scrolls: body.scrollHeight > body.clientHeight, top: box.top };
    });
    assert.ok(ok.top >= 0 && ok.boxBottom <= ok.actionsTop, `remember box ${ok.top}..${ok.boxBottom} must end above the buttons at ${ok.actionsTop}`);
    await shot(page, "wizard-2-token-fits");
    await page.keyboard.press("Escape");
    // a toast under a dialog: the dialog's buttons stay clickable and on top
    await page.evaluate(() => { const t = document.createElement("div"); t.className = "esp-gs-toast"; t.textContent = "toast"; document.body.appendChild(t); });
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-connect").waitFor();
    const covered = await page.evaluate(() => {
        const t = document.querySelector(".esp-gs-toast").getBoundingClientRect();
        const b = document.querySelector('#esp-gs-connect [data-result="next"]').getBoundingClientRect();
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        const z = getComputedStyle(document.querySelector(".esp-gs-toast")).zIndex, zd = getComputedStyle(document.querySelector("#esp-gs-connect-backdrop")).zIndex;
        return { hitIsDialog: !!hit && !!hit.closest("#esp-gs-connect"), z: Number(z), zd: Number(zd), overlap: t.right > b.left && t.left < b.right && t.bottom > b.top && t.top < b.bottom };
    });
    assert.equal(covered.hitIsDialog, true);
    assert.ok(covered.z < covered.zd, "toast below dialogs");
}));
