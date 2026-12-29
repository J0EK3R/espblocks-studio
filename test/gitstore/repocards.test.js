// repocards.test.js - the choice of the repository cards (repo-cards-model.ts) and the display preference (ViewPrefs).
// No browser: the DOM part is covered by test/e2e/gitstore.test.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { cardsFor, MAX_REPO_CARDS } = require("../../built/editor/gitstore/repo-cards-model");
const { ViewPrefs, SHOW_CARDS_KEY } = require("../../built/editor/gitstore/token-store");

/** A remote project as the listing holds it. */
const proj = (folder, name, repoId, extra = {}) => ({ folder, name, repoId, board: "iotbit", editor: "blocksprj", treeSha: "t", nodes: [], ...extra });
/** headerOf from a plain object. */
const links = o => id => o[id];
const all = () => true;
const none = () => false;

test("an unlinked project gets a card", () => {
    const r = cardsFor({ projects: [proj("a-1", "A", "ra")] }, links({}), all);
    assert.deepEqual(r.cards, [{ folder: "a-1", name: "A", board: "iotbit" }]);
    assert.equal(r.hidden, 0);
    assert.equal(r.more, 0);
});

test("a project linked to a live local project gets no card", () => {
    const r = cardsFor({ projects: [proj("a-1", "A", "ra")] }, links({ ra: "h1" }), id => id === "h1");
    assert.deepEqual(r.cards, []);
});

test("linked, but the local project is gone or was deleted this session: the card shows again", () => {
    const r = cardsFor({ projects: [proj("a-1", "A", "ra")] }, links({ ra: "h1" }), none);
    assert.equal(r.cards.length, 1);
});

test("projects with a problem are counted, never shown", () => {
    const r = cardsFor({ projects: [proj("a-1", "A", "ra", { problem: "damaged" }), proj("b-1", "B", "rb")] }, links({}), all);
    assert.deepEqual(r.cards.map(c => c.folder), ["b-1"]);
    assert.equal(r.hidden, 1);
});

test("no listing, an empty listing and a project without id", () => {
    assert.deepEqual(cardsFor(null, links({}), all), { cards: [], hidden: 0, more: 0 });
    assert.deepEqual(cardsFor({ projects: [] }, links({}), all), { cards: [], hidden: 0, more: 0 });
    assert.equal(cardsFor({ projects: [proj("x", "X", null)] }, links({}), all).cards.length, 1);
});

test("sorted by name, case-insensitive; equal names keep the listing order", () => {
    const r = cardsFor({ projects: [proj("z-1", "zeta", "1"), proj("b-2", "Beta", "2"), proj("b-1", "Beta", "3"), proj("a-1", "alpha", "4")] }, links({}), none);
    assert.deepEqual(r.cards.map(c => c.folder), ["a-1", "b-2", "b-1", "z-1"]);
});

test("more than the cap: the cap is shown and the rest is counted", () => {
    const projects = Array.from({ length: 60 }, (_, i) => proj("p" + i, "P" + String(i).padStart(2, "0"), "r" + i));
    const r = cardsFor({ projects }, links({}), all);
    assert.equal(MAX_REPO_CARDS, 48);
    assert.equal(r.cards.length, 48);
    assert.equal(r.more, 12);
    assert.equal(cardsFor({ projects }, links({}), all, 5).more, 55);
});

test("hostile names are passed on as plain strings (the DOM code sets text only)", () => {
    const name = '<img src=x onerror="alert(1)">';
    assert.equal(cardsFor({ projects: [proj("h-1", name, "rh")] }, links({}), all).cards[0].name, name);
});

/** A storage with the Storage interface. */
const mem = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => { m.set(k, v); }, removeItem: k => { m.delete(k); } }; };

test("ViewPrefs: on by default, '0' is off, '1' is on, other values mean on", () => {
    const s = mem();
    const p = new ViewPrefs(s);
    assert.equal(p.showCards(), true);
    p.setShowCards(false);
    assert.equal(s.getItem(SHOW_CARDS_KEY), "0");
    assert.equal(new ViewPrefs(s).showCards(), false, "survives a reload");
    p.setShowCards(true);
    assert.equal(s.getItem(SHOW_CARDS_KEY), "1");
    s.setItem(SHOW_CARDS_KEY, "garbage");
    assert.equal(new ViewPrefs(s).showCards(), true);
});

test("ViewPrefs: a broken storage never throws; the choice lasts in memory", () => {
    const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("blocked"); } };
    const p = new ViewPrefs(broken);
    assert.equal(p.showCards(), true);
    p.setShowCards(false);
    assert.equal(p.showCards(), false);
});
