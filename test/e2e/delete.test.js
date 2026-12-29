// delete.test.js - Playwright (Chromium) tests of deleting projects in the GitHub repository (editor/gitstore/delete-flow.ts) against the
// fake GitHub server (test/helpers/fake-github.js). No real GitHub, no real token, never the user's repository.
//
// Covers the three dialog variants (device only, device + repository, repository card) with mouse, keyboard and touch; that the
// whole repository tree changes by exactly one folder (and not at all for "Only on this device" or a cancel); the failure cases
// (offline, refused write, folder changed while the question was open, folder already gone, local delete failing after the
// repository delete); one action at a time (double click, busy click on a repository card); a second tab; and screenshots of the
// dialogs in both themes at three sizes (ESP_SHOTS=<dir>). Needs `npm run build` first.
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
    try { await body({ e, fake, open, pages }); } finally { for (const p of pages) await p.context().close().catch(() => undefined); await fake.stop(); }
};

const uuid = n => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
/** Seeds repository-only projects with ONE commit. `list` = [[name, number]]; returns the folders by name. */
function seed(fake, list) {
    const files = {}, folders = {};
    for (const [name, n] of list) {
        const folder = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${String(n).padStart(8, "0")}`;
        folders[name] = folder;
        Object.assign(files, {
            [`espblocks/${folder}/espblocks-project.json`]: JSON.stringify({ format: 1, id: uuid(n), name, board: "iotbit", target: "espblocks", editor: "blocksprj" }),
            [`espblocks/${folder}/main.ts`]: "", [`espblocks/${folder}/main.blocks`]: "<xml/>",
            [`espblocks/${folder}/pxt.json`]: JSON.stringify({ name, dependencies: { core: "*" }, files: ["main.ts", "main.blocks"] })
        });
    }
    fake.commitFiles(files, "seed");
    return folders;
}

/** The home page with a connected repository and one uploaded project; resolves with page, id and folder. */
async function connectedWithProject(open, fake, name = "Proj", opts = {}) {
    const page = await open(opts);
    const id = await H.createProject(page, name, "M");
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await H.pressCloud(page, id);
    await H.waitState(page, id, "uptodate");
    const folder = Object.keys(fake.files()).find(p => p.endsWith("/espblocks-project.json") && JSON.parse(fake.files()[p]).name === name).split("/")[1];
    return { page, id, folder };
}

const trash = (page, id) => page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-delete`);
const dialog = page => page.locator("#esp-delete-dialog");
const red = page => page.locator("#esp-delete-dialog .esp-danger");
const radio = (page, value) => page.locator(`#esp-delete-dialog input[type=radio][value=${value}]`);
const repoCards = page => page.locator("#esp-repo-cards .esp-rc-card");
const waitCards = (page, n) => page.waitForFunction(k => document.querySelectorAll("#esp-repo-cards .esp-rc-card").length === k, n, { timeout: 20000 });
const tree = fake => fake.blobShas();
const without = (t, folder) => Object.fromEntries(Object.entries(t).filter(([p]) => !p.startsWith(`espblocks/${folder}/`)));
/** Header ids and names of the local projects. */
const locals = H.projectsOf;
/** The link map of the page's browser storage (sync map). */
const links = page => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("espblocks.git.map") || "{\"projects\":{}}").projects));
/** What a failing assertion needs to be understood: ids and names on the page, repository folders, errors with stack. */
const why = async (page, fake) => JSON.stringify({
    cards: await page.evaluate(() => Array.from(document.querySelectorAll(".esp-card-actions")).map(r => [r.dataset.projectId, r.dataset.projectName])),
    repoCards: await page.evaluate(() => Array.from(document.querySelectorAll("#esp-repo-cards .esp-rc-name")).map(n => n.textContent)),
    projects: await locals(page).catch(() => "?"), folders: Object.keys(fake.files()).filter(p => p.endsWith("/espblocks-project.json")), errors: page.errors
});
const toastText = page => page.locator(".esp-gs-toast").innerText();

test("there is a build to test", () => { assert.ok(env.baseUrl); });

test("device + repository dialog: 'Only on this device' preselected, Cancel focused, red text follows the choice; a cancel changes nothing", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id } = await connectedWithProject(open, fake);
    const before = tree(fake), head = fake.head;
    await trash(page, id).click();
    await dialog(page).waitFor();
    assert.equal(await radio(page, "device").isChecked(), true, "device only is preselected");
    assert.equal(await radio(page, "both").isChecked(), false);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel", "Cancel keeps the initial focus");
    assert.equal(await red(page).innerText(), "Delete on this device");
    const text = await dialog(page).innerText();
    assert.match(text, /Only on this device/);
    assert.match(text, /On this device and in the repository/);
    assert.match(text, /Older versions stay in the git history of the repository, but the studio cannot bring them back/);
    assert.doesNotMatch(text, /changed in the repository|never uploaded/, "an up-to-date project has no warning");
    await radio(page, "both").check();
    assert.equal(await red(page).innerText(), "Delete here and in the repository");
    for (const how of ["Cancel button", "Escape", "close button", "backdrop"]) {
        if (!await dialog(page).count()) { await trash(page, id).click(); await dialog(page).waitFor(); }
        if (how === "Cancel button") await dialog(page).locator(".esp-dlg-btn", { hasText: "Cancel" }).click();
        else if (how === "Escape") await page.keyboard.press("Escape");
        else if (how === "close button") await dialog(page).locator(".esp-dlg-close").click();
        else await page.mouse.click(3, 3);
        await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
        assert.deepEqual(tree(fake), before, how);
        assert.equal(fake.head, head, how);
        assert.equal((await locals(page)).length, 1, how);
    }
    H.noErrors(page);
}));

test("'Only on this device': the project is deleted here, the repository tree is byte-identical, its card appears", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Keep in repo");
    const before = tree(fake), head = fake.head;
    await trash(page, id).click();
    await red(page).click();
    await H.settle(page);
    assert.deepEqual(tree(fake), before);
    assert.equal(fake.head, head);
    assert.deepEqual(await locals(page), []);
    await waitCards(page, 1);
    assert.equal(await page.locator("#esp-repo-cards .esp-rc-name").innerText(), "Keep in repo", await why(page, fake));
    assert.ok(fake.files()[`espblocks/${folder}/main.ts`] !== undefined);
    H.noErrors(page);
}));

test("'On this device and in the repository': ONE commit removes exactly this folder, the local copy goes, no card, no link, nothing else changes", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    fake.commitFiles({ "bc2/data.json": "{}", "docs/guide.md": "# g\n" }, "other app");
    const folders = seed(fake, [["Other remote", 5]]);
    const { page, id, folder } = await connectedWithProject(open, fake, "Delete both");
    const keep = await H.createProject(page, "Stays", "K");
    await H.pressCloud(page, keep);
    await H.waitState(page, keep, "uptodate");
    await waitCards(page, 1);
    const before = tree(fake), n = fake.history.length;
    assert.deepEqual((await links(page)).sort(), [id, keep].sort());
    await trash(page, id).click();
    await radio(page, "both").check();
    await red(page).click();
    await H.settle(page);
    assert.equal(fake.history.length, n + 1, "exactly one commit");
    assert.deepEqual(tree(fake), without(before, folder), "the whole tree differs by exactly this folder: " + await why(page, fake));
    assert.equal(fake.commits.get(fake.head).message, 'Delete project "Delete both" (iotbit)');
    assert.deepEqual((await locals(page)).map(p => p.id), [keep]);
    assert.deepEqual(await links(page), [keep], "the link is gone, the other one stays");
    await page.waitForTimeout(800);
    assert.deepEqual(await page.locator("#esp-repo-cards .esp-rc-name").allInnerTexts(), ["Other remote"], "no card of the deleted project, not even for a moment: " + await why(page, fake));
    assert.match(await toastText(page), /Deleted .Delete both. on this device and in the repository \(commit [0-9a-f]{7}\)/);
    assert.ok(fake.files()[`espblocks/${folders["Other remote"]}/main.ts`] !== undefined);
    // the card marks are right: the other project is up to date, a refresh changes nothing
    await H.waitState(page, keep, "uptodate");
    await H.clickRepoButton(page);
    await page.locator("#esp-gs-repo").waitFor();
    assert.doesNotMatch(await page.locator("#esp-gs-repo").innerText(), /Delete both/);
    await H.closeRepo(page);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.waitForTimeout(2500);
    assert.deepEqual((await locals(page)).map(p => p.id), [keep], "also after a reload");
    assert.deepEqual(await page.locator("#esp-repo-cards .esp-rc-name").allInnerTexts(), ["Other remote"]);
    H.noErrors(page);
}));

test("keyboard: arrow keys change the choice, Tab reaches Cancel and the red button, Enter deletes in both places", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Keys");
    const before = tree(fake);
    await trash(page, id).focus();
    await page.keyboard.press("Enter");
    await dialog(page).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    await page.keyboard.press("Shift+Tab");                              // the checked radio
    assert.equal(await page.evaluate(() => document.activeElement.value), "device");
    await page.keyboard.press("ArrowDown");                              // second radio, selected by the arrow
    assert.equal(await page.evaluate(() => document.activeElement.value), "both");
    assert.equal(await red(page).innerText(), "Delete here and in the repository");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Delete here and in the repository");
    await page.keyboard.press("Tab");                                    // the dialog traps focus
    assert.ok(await page.evaluate(() => !!document.activeElement.closest("#esp-delete-dialog")));
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await H.settle(page);
    assert.deepEqual(tree(fake), without(before, folder));
    assert.deepEqual(await locals(page), []);
    H.noErrors(page);
}));

test("touch: tap the trash, tap the second choice, tap the red button", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Taps", { width: 390, height: 844, touch: true });
    const before = tree(fake);
    await trash(page, id).tap();
    await dialog(page).waitFor();
    const box = await radio(page, "both").locator("xpath=ancestor::label").boundingBox();
    assert.ok(box.height >= 44, "touch target of a choice is at least 44 px high");
    await radio(page, "both").locator("xpath=ancestor::label").tap();
    assert.equal(await radio(page, "both").isChecked(), true);
    await red(page).tap();
    await H.settle(page);
    assert.deepEqual(tree(fake), without(before, folder));
    assert.deepEqual(await locals(page), []);
    H.noErrors(page);
}));

test("warnings: changed in the repository since the last sync, changes never uploaded, both; a project that is not linked has no choice", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Warn");
    // changed on another device
    fake.commitFiles({ [`espblocks/${folder}/main.ts`]: "// other device\n" }, "other device");
    await trash(page, id).click();
    await dialog(page).waitFor();
    let text = await dialog(page).innerText();
    assert.match(text, /changed since this device last synced it \(for example on another device\)/);
    assert.doesNotMatch(text, /never uploaded/);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    // plus a local change
    await H.editProject(page, id, "marker.ts", "// local\n");
    await trash(page, id).click();
    await dialog(page).waitFor();
    text = await dialog(page).innerText();
    assert.match(text, /changed since this device last synced it/);
    assert.match(text, /never uploaded are lost too/);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    // not stored: the old question, no radio
    const lone = await H.createProject(page, "Lone", "L");
    await trash(page, lone).click();
    await dialog(page).waitFor();
    assert.equal(await dialog(page).locator("input").count(), 0);
    assert.equal(await red(page).innerText(), "Delete");
    H.noErrors(page);
}));

test("no choice and a reason when the repository cannot be changed: offline, read-only token, archived repository, damaged folder", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Locked");
    const before = tree(fake);
    const plain = async re => {
        await trash(page, id).click();
        await dialog(page).waitFor();
        assert.equal(await dialog(page).locator("input[type=radio]").count(), 0, "no choice");
        assert.match(await dialog(page).innerText(), re);
        assert.equal(await red(page).innerText(), "Delete");
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
        await page.keyboard.press("Escape");
        await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    };
    fake.offline = true;
    await plain(/The repository could not be read \(No connection to GitHub/);
    fake.offline = false;
    fake.archived = true;
    await plain(/archived and cannot be changed/);
    fake.archived = false;
    fake.tokens.get(TOKEN).write = false;                                 // the token turns read-only
    await plain(/token can only read this repository/);
    fake.tokens.get(TOKEN).write = true;
    fake.commitFiles({ [`espblocks/${folder}/espblocks-project.json`]: "{ damaged" }, "damage");
    await plain(/has a problem/);
    assert.equal(Object.keys(tree(fake)).length, Object.keys(before).length);
    // the plain question still deletes on the device
    await trash(page, id).click();
    await red(page).click();
    await H.settle(page);
    assert.deepEqual(await locals(page), []);
    assert.ok(fake.files()[`espblocks/${folder}/main.ts`] !== undefined, "the repository copy stays");
    H.noErrors(page);
}));

test("failures while deleting keep the local copy and say so: refused write, lost connection (unclear), server error", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Fails");
    const before = tree(fake), head = fake.head;
    const attempt = async () => {
        await trash(page, id).click();
        await radio(page, "both").check();
        await red(page).click();
        const box = page.locator("#esp-gs-error");
        await box.waitFor({ timeout: 20000 });
        const text = await box.innerText();
        await box.locator("button.esp-dlg-btn").click();
        await H.settle(page);
        assert.equal((await locals(page)).length, 1, "the local copy stays: " + await why(page, fake));
        return text;
    };
    fake.failOnce((m, p) => m === "POST" && p.endsWith("/git/trees"), 403, { message: "Resource not accessible by personal access token" });
    let text = await attempt();
    assert.match(text, /Nothing was deleted/);
    assert.match(text, /token may only read/);
    assert.match(text, /still on this device and in the repository/);
    assert.deepEqual(tree(fake), before);
    fake.failOnce((m, p) => m === "PATCH", 500, { message: "boom" });
    text = await attempt();
    assert.match(text, /Unclear result in the repository/);
    assert.match(text, /It is not known whether the repository was changed/);
    assert.match(text, /still on this device/);
    assert.match(text, /Trying again is safe/);
    assert.doesNotMatch(text, /Nothing was changed/);
    assert.equal(fake.head, head);
    // a read failure while checking the state is no failure of the delete: the question simply has no choice (tested above)
    assert.equal(await trash(page, id).count(), 1);
    await H.waitState(page, id, "uptodate");
    H.noErrors(page);
}));

test("lost response: the ref update worked but the answer is lost -> unclear text, local copy stays, the second attempt says gone (no second commit) and deletes locally", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Lost answer");
    let dropped = false;
    await page.route(`${fake.url}/**`, async route => {
        const r = route.request();
        if (!dropped && r.method() === "PATCH" && /\/git\/refs\//.test(r.url())) { dropped = true; await route.fetch(); await route.abort("connectionreset"); }   // the server did it, the client never hears
        else await route.continue();
    });
    await trash(page, id).click();
    await radio(page, "both").check();
    await red(page).click();
    const box = page.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    const text = await box.innerText();
    assert.match(text, /It is not known whether the repository was changed/);
    assert.match(text, /still on this device/);
    assert.match(text, /Trying again is safe/);
    assert.doesNotMatch(text, /Nothing was changed|Nothing was deleted/);
    await box.locator("button.esp-dlg-btn").click();
    await H.settle(page);
    assert.ok(dropped);
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${folder}/`)), "the repository did change");
    assert.equal((await locals(page)).length, 1, "the local copy stays");
    const head = fake.head;
    await H.waitState(page, id, "removed");
    await trash(page, id).click();
    await dialog(page).waitFor();
    assert.equal(await radio(page, "both").count(), 0, "the folder is gone, so there is no choice any more");
    await red(page).click();
    await H.settle(page);
    assert.equal(fake.head, head, "no second commit");
    assert.deepEqual(await locals(page), []);
    H.noErrors(page);
}));

test("the folder changed while the question was open: nothing is deleted, the question comes again with the new state", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Moving");
    await trash(page, id).click();
    await radio(page, "both").check();
    fake.commitFiles({ [`espblocks/${folder}/main.ts`]: "// changed after the question appeared\n" }, "other device");
    const head = fake.head;
    await red(page).click();
    const box = page.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    assert.match(await box.innerText(), /changed in the repository after the question was shown\. Nothing was deleted/);
    await box.locator("button.esp-dlg-btn").click();
    await dialog(page).waitFor({ timeout: 20000 });                         // asked again
    assert.equal(fake.head, head, "no commit");
    assert.equal(await radio(page, "device").isChecked(), true, "preselection is back to device only");
    assert.match(await dialog(page).innerText(), /changed since this device last synced it/);
    assert.equal((await locals(page)).length, 1);
    assert.equal(fake.files()[`espblocks/${folder}/main.ts`], "// changed after the question appeared\n");
    // this time the user agrees to what is there now
    await radio(page, "both").check();
    await red(page).click();
    await H.settle(page);
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${folder}/`)));
    assert.deepEqual(await locals(page), []);
    H.noErrors(page);
}));

test("the folder is already gone when the user confirms: done in the repository, the local copy is deleted, no error, no commit", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Vanishing");
    await trash(page, id).click();
    await radio(page, "both").check();
    fake.commitFiles(Object.fromEntries(Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${folder}/`)).map(p => [p, null])), "deleted elsewhere");
    const head = fake.head;
    await red(page).click();
    await H.settle(page);
    assert.equal(fake.head, head, "no commit of ours");
    assert.deepEqual(await locals(page), []);
    assert.match(await toastText(page), /already gone from the repository/);
    await page.waitForTimeout(800);
    assert.equal(await repoCards(page).count(), 0);
    H.noErrors(page);
}));

test("deleted in the repository but not on this device: the message says exactly that, the project stays and shows 'removed from the repository'", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page, id, folder } = await connectedWithProject(open, fake, "Half");
    await page.evaluate(() => { window.__espExt.projectView.removeProject = () => { throw new Error("injected local failure"); }; });
    await trash(page, id).click();
    await radio(page, "both").check();
    await red(page).click();
    const box = page.locator("#esp-card-error");
    await box.waitFor({ timeout: 30000 });
    const text = await box.innerText();
    assert.match(text, /Deleted in the repository, but not on this device/);
    assert.match(text, /deleted in the repository, but it could not be deleted on this device/);
    assert.match(text, /injected local failure/);
    await box.locator("button.esp-dlg-btn").click();
    await H.settle(page);
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${folder}/`)), "gone in the repository");
    assert.equal((await locals(page)).length, 1, "still on this device");
    await H.waitState(page, id, "removed");
    assert.equal(await repoCards(page).count(), 0, "the local project does not come back as a repository card");
    H.noErrors(page);
}));

test("one action at a time: a double click on the red button deletes once; a click on a repository card while the delete runs shows a message", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    seed(fake, [["Remote card", 3]]);
    const { page, id } = await connectedWithProject(open, fake, "Once");
    await waitCards(page, 1);
    const n = fake.history.length;
    await page.route(`${fake.url}/**`, async route => { await new Promise(r => setTimeout(r, 250)); await route.continue(); });   // slow network
    await trash(page, id).click();
    await radio(page, "both").check();
    await red(page).dblclick();
    await page.waitForSelector("#esp-busy");
    // the busy layer covers the cards; a click that reaches the card anyway (script, assistive technology) is answered
    await page.evaluate(() => document.querySelector("#esp-repo-cards .esp-rc-card").click());
    await page.waitForSelector(".esp-gs-toast");
    assert.match(await toastText(page), /Another action is still running/);
    await H.settle(page);
    await page.unroute(`${fake.url}/**`);
    assert.equal(fake.history.length, n + 1, "one commit: " + await why(page, fake));
    assert.equal(await page.locator("#editortools").count(), 0, "the card did not open its project");
    assert.deepEqual(await locals(page), []);
    H.noErrors(page);
}));

test("repository card: trash button, question with Cancel focused, one commit removes the folder, the card goes, the other card stays", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const folders = seed(fake, [["Alpha remote", 1], ["Beta remote", 2]]);
    fake.commitFiles({ "bc2/data.json": "{}" }, "other app");
    const page = await open();
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await waitCards(page, 2);
    const before = tree(fake), n = fake.history.length;
    const card = repoCards(page).first();
    const t = card.locator(".esp-rc-trash");
    assert.equal(await t.getAttribute("aria-label"), "Delete Alpha remote from the repository");
    const b = await t.boundingBox();
    assert.ok(b.width >= 40 && b.height >= 40);
    await t.click();
    const dlg = page.locator("#esp-delete-repo-dialog");
    await dlg.waitFor();
    assert.equal(await page.locator("#editortools").count(), 0, "the trash click does not open the project");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    assert.match(await dlg.innerText(), /Alpha remote.*is stored in owner\/store.*not on this device/s);
    assert.match(await dlg.innerText(), /studio cannot bring them back/);
    assert.equal(await dlg.locator(".esp-danger").innerText(), "Delete in the repository");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    assert.deepEqual(tree(fake), before);
    await t.click();
    await dlg.locator(".esp-danger").click();
    await H.settle(page);
    await waitCards(page, 1);
    assert.equal(fake.history.length, n + 1);
    assert.deepEqual(tree(fake), without(before, folders["Alpha remote"]));
    assert.deepEqual(await page.locator("#esp-repo-cards .esp-rc-name").allInnerTexts(), ["Beta remote"]);
    assert.match(await toastText(page), /Deleted .Alpha remote. in the repository/);
    H.noErrors(page);
}));

test("repository card by keyboard and by touch; failures keep the card", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const folders = seed(fake, [["Key card", 1], ["Touch card", 2]]);
    const page = await open({ width: 390, height: 844, touch: true });
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await waitCards(page, 2);
    // keyboard: Tab from the Open button to the trash, Enter, Tab to the red button, Enter
    await repoCards(page).first().locator(".esp-rc-open").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "esp-rc-trash");
    await page.keyboard.press("Enter");
    await page.locator("#esp-delete-repo-dialog").waitFor();
    // a refused write: the card stays, the message says nothing was deleted
    fake.failOnce((m, p) => m === "POST" && p.endsWith("/git/trees"), 403, { message: "Resource not accessible by personal access token" });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const box = page.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    assert.match(await box.innerText(), /Nothing was deleted[\s\S]*still in the repository/);
    await box.locator("button.esp-dlg-btn").click();
    await H.settle(page);
    assert.ok(fake.files()[`espblocks/${folders["Key card"]}/main.ts`] !== undefined);
    await waitCards(page, 2);
    // touch
    const before = tree(fake);
    await repoCards(page).nth(1).locator(".esp-rc-trash").tap();
    await page.locator("#esp-delete-repo-dialog .esp-danger").tap();
    await H.settle(page);
    await waitCards(page, 1);
    assert.deepEqual(tree(fake), without(before, folders["Touch card"]));
    H.noErrors(page);
}));

test("repository card: the folder changed meanwhile or is gone; a project that is on this device now cannot be deleted from its old card", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const folders = seed(fake, [["Changing", 1], ["Vanishing", 2]]);
    const page = await open();
    await H.connect(page, "owner/store", TOKEN);
    await H.closeRepo(page);
    await waitCards(page, 2);
    // changed while the question is open
    await repoCards(page).first().locator(".esp-rc-trash").click();
    await page.locator("#esp-delete-repo-dialog").waitFor();
    fake.commitFiles({ [`espblocks/${folders["Changing"]}/main.ts`]: "// changed\n" }, "other device");
    await page.locator("#esp-delete-repo-dialog .esp-danger").click();
    const box = page.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    assert.match(await box.innerText(), /Nothing was deleted/);
    await box.locator("button.esp-dlg-btn").click();
    await page.locator("#esp-delete-repo-dialog").waitFor();                // asked again
    assert.equal(fake.files()[`espblocks/${folders["Changing"]}/main.ts`], "// changed\n");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    // gone while the question is open
    await repoCards(page).nth(1).locator(".esp-rc-trash").click();
    await page.locator("#esp-delete-repo-dialog").waitFor();
    fake.commitFiles(Object.fromEntries(Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${folders["Vanishing"]}/`)).map(p => [p, null])), "deleted elsewhere");
    const head = fake.head;
    await page.locator("#esp-delete-repo-dialog .esp-danger").click();
    await H.settle(page);
    assert.equal(fake.head, head);
    assert.match(await toastText(page), /already gone/);
    await page.waitForFunction(() => !Array.from(document.querySelectorAll("#esp-repo-cards .esp-rc-name")).some(n => n.textContent === "Vanishing"), null, { timeout: 20000 });
    H.noErrors(page);
}));

test("a second tab: its stale repository card is cleaned up by a failed open; the project deleted in tab 1 does not come back in tab 2 after a reload", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const folders = seed(fake, [["Shared card", 1]]);
    const one = await open();
    await H.connect(one, "owner/store", TOKEN);
    await H.closeRepo(one);
    await waitCards(one, 1);
    // tab 2 in the same browser context (shared storage = same connection)
    const two = await one.context().newPage();
    two.errors = [];
    two.on("pageerror", e => two.errors.push("pageerror: " + e.message + "\n" + e.stack));
    await two.addInitScript(api => { window.__espGitApiBase = api; }, fake.url);
    await two.goto(env.baseUrl + "/index.html", { waitUntil: "networkidle" });
    await two.waitForSelector(".newprojectcard", { timeout: 30000 });
    await waitCards(two, 1);
    // tab 1 deletes the folder in the repository
    await repoCards(one).first().locator(".esp-rc-trash").click();
    await one.locator("#esp-delete-repo-dialog .esp-danger").click();
    await H.settle(one);
    await waitCards(one, 0);
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${folders["Shared card"]}/`)));
    // tab 2 still shows the card; opening it says the project is gone and the card disappears
    await repoCards(two).first().click();
    const box = two.locator("#esp-gs-error");
    await box.waitFor({ timeout: 20000 });
    assert.match(await box.innerText(), /not in the repository any more/);
    await box.locator("button.esp-dlg-btn").click();
    await waitCards(two, 0);
    assert.equal(await two.locator("#editortools").count(), 0);
    assert.deepEqual(two.errors, []);
    H.noErrors(one);
}));

test("a project deleted in both places in tab 1 is gone in tab 2 after a reload: no local card, no repository card, no link", { timeout: 300000 }, withFake({}, async ({ fake, open }) => {
    const { page: one, id } = await connectedWithProject(open, fake, "Two tabs");
    const two = await one.context().newPage();
    await two.addInitScript(api => { window.__espGitApiBase = api; }, fake.url);
    await two.goto(env.baseUrl + "/index.html", { waitUntil: "networkidle" });
    await two.waitForSelector(".newprojectcard", { timeout: 30000 });
    await H.waitState(two, id, "uptodate");
    await trash(one, id).click();
    await radio(one, "both").check();
    await red(one).click();
    await H.settle(one);
    await two.reload({ waitUntil: "networkidle" });
    await two.waitForSelector(".newprojectcard", { timeout: 30000 });
    await two.waitForTimeout(3000);
    assert.deepEqual(await H.projectsOf(two), []);
    assert.equal(await two.locator("#esp-repo-cards .esp-rc-card").count(), 0);
    assert.deepEqual(await links(two), []);
    assert.equal(await two.locator(".esp-card-actions").count(), 0);
}));

for (const [w, h, label] of [[1920, 1080, "desktop"], [1000, 475, "tablet"], [390, 844, "phone"]]) {
    for (const hc of [false, true]) {
        test(`screenshots (${label}, ${hc ? "high contrast" : "default"}): home with a conflict mark and a repository card, the choice dialog, the repository card dialog (only with ESP_SHOTS)`, { timeout: 300000, skip: !SHOTS }, withFake({}, async ({ fake, open }) => {
            const folders = seed(fake, [["Remote only robot", 4]]);
            const page = await open({ width: w, height: h, hc, touch: w < 500 });
            const id = await H.createProject(page, "Blinky robot", "M");
            await H.connect(page, "owner/store", TOKEN);
            await H.closeRepo(page);
            await H.pressCloud(page, id);
            await H.waitState(page, id, "uptodate");
            // changed here AND in the repository: the "!" conflict mark
            const folder = Object.keys(fake.files()).find(p => p.endsWith("/espblocks-project.json") && JSON.parse(fake.files()[p]).name === "Blinky robot").split("/")[1];
            await H.editProject(page, id, "marker.ts", "// local\n");
            fake.commitFiles({ [`espblocks/${folder}/main.ts`]: "// other device\n" }, "other device");
            await H.clickRepoButton(page);
            await page.locator("#esp-gs-repo").waitFor();
            await page.locator("#esp-gs-repo button", { hasText: "Refresh" }).click();
            await page.waitForTimeout(800);
            await H.closeRepo(page);
            await H.waitState(page, id, "conflict");
            await waitCards(page, 1);
            const tag = `${hc ? "hc" : "default"}-${w}x${h}`;
            await page.waitForTimeout(500);
            await shot(page, `home-conflict-${tag}`);
            await trash(page, id).click();
            await dialog(page).waitFor();
            await shot(page, `delete-device-selected-${tag}`);
            await radio(page, "both").check();
            await shot(page, `delete-both-selected-${tag}`);
            await page.keyboard.press("Escape");
            await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
            await repoCards(page).first().locator(".esp-rc-trash").click();
            await page.locator("#esp-delete-repo-dialog").waitFor();
            await shot(page, `delete-repository-card-${tag}`);
            assert.ok(folders["Remote only robot"]);
        }));
    }
}
