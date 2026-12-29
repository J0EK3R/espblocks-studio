// boards.test.js - drift and consistency tests of the board facts, the card texts and the documentation pages (no browser).
//
// Covers task 229: card descriptions, generated spec tables and the overview come from docs/boards/boards.json plus
// docs/boards/bench-results.json (scripts/boards-docs.js); every board and every bundled extension has a page; relative links
// of the new pages resolve; the score maths (reference board = 100) and the "not measured" rule hold.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const docs = require("../../scripts/boards-docs");

const ROOT = path.resolve(__dirname, "../..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = p => fs.existsSync(path.join(ROOT, p));

/** Names of the hw--- board packages in libs/. */
const hwIds = () => fs.readdirSync(path.join(ROOT, "libs")).filter(d => d.startsWith("hw---")).map(d => d.slice(5)).sort();

test("boards.json lists exactly the board packages of libs/", () => {
    assert.deepEqual([...docs.boardIds()].sort(), hwIds());
    assert.ok(docs.DATA.boards[docs.DATA.reference], "reference board exists");
});

test("generated files are up to date (cards, spec tables, overview)", () => {
    for (const [file, text] of Object.entries(docs.expectedFiles())) {
        assert.equal(fs.readFileSync(file, "utf8"), text, `${path.relative(ROOT, file)} is out of date: node scripts/boards-docs.js --write`);
    }
});

test("every card description equals cardText() and is safe for PXT's localisation", () => {
    for (const id of docs.boardIds()) {
        const card = JSON.parse(read(`libs/hw---${id}/pxt.json`)).card;
        assert.equal(card.description, docs.cardText(id));
        assert.doesNotMatch(card.description, /\?/, `${id}: no confirmation marks on the cards`);
        assert.doesNotMatch(card.description, /[{}]/, `${id}: braces are read as localisation patterns`);
        assert.ok(card.description.length <= 120, `${id}: card text too long for 390 px (${card.description.length})`);
    }
});

test("every board has a page, a photo, a pin page and the markers of the generated block", () => {
    for (const id of docs.boardIds()) {
        assert.ok(exists(`docs/boards/${id}.md`), `${id}: page`);
        assert.ok(exists(`docs/static/boards/${id}.jpg`), `${id}: photo`);
        const page = read(`docs/boards/${id}.md`);
        assert.match(page, /<!-- BEGIN specs -->/);
        assert.match(page, /<!-- END specs -->/);
        assert.match(page, new RegExp(`\\(\\.\\./static/boards/${id}\\.jpg\\)`), `${id}: page shows the photo`);
    }
    assert.ok(exists("docs/boards/README.md"));
});

test("relative links of the new pages resolve to existing files", () => {
    const files = [...fs.readdirSync(path.join(ROOT, "docs/boards")).filter(f => f.endsWith(".md")).map(f => `docs/boards/${f}`),
        ...fs.readdirSync(path.join(ROOT, "docs/extensions")).map(f => `docs/extensions/${f}`), "docs/extensions.md"];
    for (const f of files) {
        for (const m of read(f).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(#[^)]*)?\)/g)) {
            const target = path.normalize(path.join(path.dirname(f), m[1]));
            assert.ok(exists(target), `${f}: broken link ${m[1]}`);
        }
    }
});

test("a measured board has at least three runs; an unmeasured board says so on its card and in its table", () => {
    for (const id of docs.boardIds()) {
        const rec = docs.RESULTS.boards[id];
        const card = docs.cardText(id);
        if (!rec) {
            assert.match(card, /Speed: not measured yet$/);
            assert.doesNotMatch(card, /free RAM/);
            assert.match(docs.renderSpecTable(id), /\| Speed score \| not measured \|/);
        } else {
            assert.ok(rec.runs.length >= 3 && rec.heaps.length >= 3, `${id}: at least 3 speed runs and 3 heap runs`);
            assert.match(card, /Speed \d/);
            assert.ok(rec.date && rec.micropython && rec.conditions, `${id}: date, MicroPython version and conditions are recorded`);
        }
    }
});

test("the reference board scores exactly 100 and a twice as fast board scores 200", () => {
    const ref = { int: 800, float: 1000, collections: 400, calls: 600 };
    assert.equal(docs.scoreOf(ref, ref), 100);
    const fast = Object.fromEntries(Object.entries(ref).map(([k, v]) => [k, v / 2]));
    assert.ok(Math.abs(docs.scoreOf(fast, ref) - 200) < 1e-9);
    const mixed = { int: 400, float: 2000, collections: 400, calls: 600 };   // 2x faster, 2x slower, equal, equal -> geometric mean 1
    assert.ok(Math.abs(docs.scoreOf(mixed, ref) - 100) < 1e-9);
    assert.equal(docs.sig2(123.456), 120);
    assert.equal(docs.sig2(7.46), 7.5);
    assert.equal(docs.median([3, 1, 2]), 2);
    assert.equal(docs.median([4, 1, 3, 2]), 2.5);
});

test("the measured reference board shows 100 on its card", () => {
    const ref = docs.DATA.reference;
    if (docs.RESULTS.boards[ref]) assert.equal(docs.speed(ref).score, 100);
});

test("every bundled extension of the Extensions dialog has a page and a link in extensions.md", () => {
    const offered = fs.readdirSync(path.join(ROOT, "libs")).filter(d => exists(`libs/${d}/pxt.json`) && !/prj$/.test(d) && !/---/.test(d))
        .filter(d => { const j = JSON.parse(read(`libs/${d}/pxt.json`)); return !j.hidden && d !== "core"; }).sort();
    const listed = /EXTENSION_PAGES = (\[[^\]]*\])/.exec(read("editor/board-cards.ts"));
    assert.ok(listed, "EXTENSION_PAGES found in editor/board-cards.ts");
    assert.deepEqual(JSON.parse(listed[1].replace(/'/g, '"')).sort(), offered);
    for (const name of offered) {
        assert.ok(exists(`docs/extensions/${name}.md`), `${name}: page`);
        assert.match(read("docs/extensions.md"), new RegExp(`\\(extensions/${name}\\.md\\)`), `${name}: linked from extensions.md`);
        assert.ok(read(`docs/extensions/${name}.md`).length > 800, `${name}: page has content`);
    }
});

test("the link base of the editor points at pages that exist in this repository", () => {
    const base = /DOCS_BASE = "([^"]+)"/.exec(read("editor/board-cards.ts"))[1];
    assert.equal(base, "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/");
    for (const id of docs.boardIds()) assert.ok(exists(`docs/boards/${id}.md`));
});

// The pure helpers of editor/board-cards.ts (need `npm run build`, which compiles the editor to built/editor).
const compiled = path.join(ROOT, "built/editor/board-cards.js");
test("board-cards helpers: URLs, bundled names and board lookup", { skip: !fs.existsSync(compiled) && "run npm run build first" }, () => {
    const cards = require(compiled);
    assert.equal(cards.boardDetailsUrl("foxbit"), "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/boards/foxbit.md");
    assert.equal(cards.extensionUrl("superbit"), "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/extensions/superbit.md");
    assert.equal(cards.extensionUrl("unknown"), "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/extensions.md");
    assert.equal(cards.extensionsHelpUrl(), "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/extensions.md");
    assert.equal(cards.hardwareHelpUrl(), "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/boards/README.md");
    assert.equal(cards.bundledNameOf("/reference/iot"), "iot");
    assert.equal(cards.bundledNameOf("https://github.com/x/y"), null);
    assert.equal(cards.bundledNameOf(null), null);
    const card = { querySelector: () => ({ textContent: "  Board for Fox:bit " }) };
    assert.equal(cards.boardIdOfCard(card, [{ name: "hw---iotbit", card: { name: "Board for iot:bit" } }, { name: "hw---foxbit", card: { name: "Board for Fox:bit" } }]), "foxbit");
    assert.equal(cards.boardIdOfCard(card, []), null);
});
