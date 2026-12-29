// gitstore.helpers.js - shared helpers of the Playwright tests of the repository storage: a studio page pointed at the fake
// GitHub server, the connect wizard driven through the UI, project creation, state waits.
"use strict";
const assert = require("node:assert/strict");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");
const { FakeGitHub } = require("../helpers/fake-github");

const ROOT = path.resolve(__dirname, "../..");
const KEY_THEME = "espblocks/user-pref:colorThemeIds";
const HC = "pxt-high-contrast";
const IGNORED = [/Permissions policy violation: unload/, /reading 'config'/];
const TOKEN = "github_pat_E2ETOKEN_not_real_0123456789abcdef";

/** One test environment: static server of the build, fake GitHub, browser. */
async function environment(fakeOptions = {}) {
    const server = await serve(path.join(ROOT, "built/packaged"), 0);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    const fake = new FakeGitHub(fakeOptions);
    fake.addToken(TOKEN);
    await fake.start();
    return { server, baseUrl, browser, fake, async close() { await browser.close(); server.close(); await fake.stop(); } };
}

/** Opens the studio home page in a fresh browser context (one context = one device). */
async function openStudio(env, { width = 1000, height = 475, hc = false, touch = false, storage = {}, api = true } = {}) {
    const context = await env.browser.newContext({ viewport: { width, height }, hasTouch: touch });
    const page = await context.newPage();
    page.errors = [];
    page.consoleLog = [];
    // the stack is kept: an unexplained page error (PXT or ours?) must be placeable from the test output alone
    page.on("pageerror", e => { if (!IGNORED.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message + "\n" + (e.stack || "(no stack)")); });
    page.on("console", m => {
        page.consoleLog.push(m.text());
        if (m.type() === "error" && !IGNORED.some(r => r.test(m.text())) && !/Failed to load resource/.test(m.text())) page.errors.push(m.text());
    });
    const prefs = { ...storage, ...(hc ? { [KEY_THEME]: JSON.stringify({ espblocks: HC }) } : {}) };
    await page.addInitScript(([s, flag, apiBase]) => {
        if (apiBase) window.__espGitApiBase = apiBase;
        if (sessionStorage.getItem(flag)) return;
        sessionStorage.setItem(flag, "1");
        for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
    }, [prefs, "esp-gs-preset", api ? env.fake.url : ""]);
    await page.goto(env.baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    return page;
}

/** What the home page shows right now (card ids and names, repository cards, page errors with stack): the text of a failure message. */
async function describePage(page) {
    const shown = await page.evaluate(() => ({
        cards: Array.from(document.querySelectorAll(".esp-card-actions")).map(r => `${r.dataset.projectId} "${r.dataset.projectName}"`),
        repoCards: Array.from(document.querySelectorAll("#esp-repo-cards .esp-rc-name")).map(n => n.textContent),
        dialog: Array.from(document.querySelectorAll(".esp-dlg")).map(d => d.id),
        busy: !!document.querySelector("#esp-busy")
    })).catch(e => ({ unreadable: String(e && e.message) }));
    return JSON.stringify({ ...shown, errors: page.errors });
}

/** Creates a project with a name and marker file through the editor, returns to the home page and returns its id. */
async function createProject(page, name, marker = "x", extra = {}) {
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(800);
    const id = await page.evaluate(async ([n, m, e]) => {
        const pv = window.__espExt.projectView;
        await pv.updateFileAsync("marker.ts", "// " + m);
        for (const [f, c] of Object.entries(e)) await pv.updateFileAsync(f, c);
        await pv.updateHeaderNameAsync(n);
        await pv.saveProjectAsync();
        return pv.state.header.id;
    }, [name, marker, extra]);
    await page.evaluate(() => window.__espExt.projectView.openHome());
    try { await page.waitForSelector(`.esp-card-actions[data-project-id="${id}"]`, { timeout: 15000 }); }
    catch (e) { throw new Error(`no card for the new project ${id} "${name}": ${await describePage(page)}`); }
    return id;
}

/** Edits a file of a project the way a user does: open it in the editor, change the file, save, return home. */
async function editProject(page, id, file, text) {
    await page.evaluate(async ([i, f, t]) => {
        const pv = window.__espExt.projectView;
        await pv.openProjectByHeaderIdAsync(i);
        for (let n = 0; n < 200 && !(pv.state.header && pv.state.header.id === i); n++) await new Promise(r => setTimeout(r, 50));
        await pv.updateFileAsync(f, t);
        await pv.saveProjectAsync();
        pv.openHome();
        for (let n = 0; n < 200 && pv.state.header; n++) await new Promise(r => setTimeout(r, 50));
    }, [id, file, text]);
    await page.waitForSelector(".newprojectcard");
}

/** The files of a stored project (a copy). */
const filesOf = (page, id) => page.evaluate(async i => ({ ...(await window.E.workspace.getTextAsync(i)) }), id);

/** Header ids and names of all projects on the device. */
const projectsOf = page => page.evaluate(() => window.E.workspace.getHeaders().filter(h => !h.isDeleted).map(h => ({ id: h.id, name: h.name })));

const cloud = (page, id) => page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-sync`);
/** Waits until the cloud button of a card shows a state. */
const waitState = async (page, id, state, timeout = 20000) => {
    try { await page.waitForSelector(`.esp-card-sync[data-project-id="${id}"][data-state="${state}"]`, { timeout }); }
    catch (e) { throw new Error(`card ${id} did not reach "${state}", it shows "${await page.locator(`.esp-card-sync[data-project-id="${id}"]`).getAttribute("data-state").catch(() => "no button")}": ${await describePage(page)}`); }
};
const noErrors = page => assert.deepEqual(page.errors, [], "page errors: " + page.errors.join(" | "));
/** Waits until the busy layer is gone. */
const settle = page => page.waitForSelector("#esp-busy", { state: "detached", timeout: 40000 });

/** Presses the Repository header button; on a narrow window it sits in the Device menu, which is opened first. */
async function clickRepoButton(page) {
    const item = page.locator("#esp-repo-button");
    // the header bar is redrawn while the editor opens, which can close the menu again: open it and click, a few times
    // (the menu button can vanish between the visibility check and the click, so both clicks are inside the retry with a short timeout)
    for (let i = 0; ; i++) {
        try {
            if (!await item.isVisible() && await page.locator("#esp-header-menu-button").isVisible()) await page.locator("#esp-header-menu-button").click({ timeout: 3000 });
            await item.click({ timeout: 3000 });
            return;
        } catch (e) { if (i >= 5) throw e; }
    }
}

/** Drives the connect wizard through the UI up to and including the final button; leaves the Repository dialog open. */
async function connect(page, repo, token, { remember = true, button = "Connect" } = {}) {
    await clickRepoButton(page);
    const dlg = page.locator("#esp-gs-connect");
    await dlg.waitFor();
    await dlg.locator("input").fill(repo);
    await dlg.locator('[data-result="next"]').click();
    await page.waitForFunction(() => /\(2\/3\)/.test(document.querySelector("#esp-gs-connect-title")?.textContent || ""));
    await dlg.locator('input[type=password]').fill(token);
    if (!remember) await dlg.locator("#esp-gs-remember").uncheck();
    await dlg.locator('[data-result="next"]').click();
    await page.waitForFunction(() => /\(3\/3\)/.test(document.querySelector("#esp-gs-connect-title")?.textContent || ""));
    await page.locator(`#esp-gs-connect [data-result="${button === "Connect" ? "connect" : "anyway"}"]:not([hidden])`).waitFor({ timeout: 20000 });
    await page.waitForFunction(() => !document.querySelector('#esp-gs-connect [data-result="connect"]:not([hidden])')?.disabled && !document.querySelector('#esp-gs-connect [data-result="anyway"]:not([hidden])')?.disabled);
    await page.locator(`#esp-gs-connect [data-result="${button === "Connect" ? "connect" : "anyway"}"]`).click();
    await page.locator("#esp-gs-repo").waitFor({ timeout: 20000 });
}

/** Closes the Repository dialog. */
async function closeRepo(page) {
    await page.locator('#esp-gs-repo [data-result="close"]').click();
    await page.waitForSelector("#esp-gs-repo", { state: "detached" });
}

/** Presses the cloud button of a card and waits until the work behind it is over. */
async function pressCloud(page, id) {
    await cloud(page, id).click();
    await page.waitForTimeout(150);
}

module.exports = { describePage, environment, openStudio, createProject, editProject, filesOf, projectsOf, cloud, waitState, noErrors, settle, connect, clickRepoButton, closeRepo, pressCloud, TOKEN, ROOT };
