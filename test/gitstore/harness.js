// harness.js - fakes for the service tests: an in-memory project store (one "device"), scripted answers to the questions, and a
// GitService wired to the fake GitHub server.
"use strict";
const { FakeGitHub } = require("../helpers/fake-github");
const { GitHubProvider } = require("../../built/editor/gitstore/github");
const { GitService } = require("../../built/editor/gitstore/service");
const { SyncMap } = require("../../built/editor/gitstore/sync-map");

const TOKEN = "github_pat_TESTTOKEN_not_a_real_token_0123456789";

/** An in-memory WorkspacePort: the projects of one device. */
class MemWorkspace {
    constructor() { this.projects = new Map(); this.next = 1; this.currentBoard = "iotbit"; this.opened = []; }
    selfCheck() { return null; }
    list() { return [...this.projects].map(([id, p]) => ({ id, name: p.name, time: p.time, editor: p.editor })); }
    async read(id) { const p = this.projects.get(id); return p ? { name: p.name, editor: p.editor, files: { ...p.files } } : null; }
    async install(name, editor, files) { const id = "h" + this.next++; this.projects.set(id, { name, editor, files: { ...files }, time: 1 }); return id; }
    async replace(id, name, files) { const p = this.projects.get(id); p.name = name; p.files = { ...files }; p.time++; }
    board() { return this.currentBoard; }
    setBoard(b) { this.currentBoard = b; }
    async open(id) { this.opened.push(id); }
    /** Test helper: a project like PXT creates. */
    add(name, extra = {}, board) {
        const files = { "main.ts": "basic.forever(() => {\n})\n", "main.blocks": "<xml/>", "pxt.json": JSON.stringify({ name, dependencies: { core: "*", hw: "*" }, files: ["main.ts", "main.blocks"] }, null, 4) + "\n", "README.md": "", "_locales/{0}-strings.json": "{}\n", ...extra };
        const id = "h" + this.next++;
        this.projects.set(id, { name, editor: "blocksprj", files, time: 1 });
        if (board) this.currentBoard = board;
        return id;
    }
    edit(id, file, text) { const p = this.projects.get(id); p.files[file] = text; p.time++; }
}

/** Scripted answers; each can be replaced by a test. Records every question. */
function makePrompts() {
    const p = {
        asked: [],
        secrets: { go: true, skipAsk: false },
        conflict: "cancel",
        removed: "cancel",
        update: true,
        async confirmSecrets(name, hits) { p.asked.push(["secrets", name, hits.length]); return p.secrets; },
        async chooseConflict(name, onlyRemote) { p.asked.push(["conflict", name]); p.onlyRemote = onlyRemote; return p.conflict; },
        async chooseRemoved(name) { p.asked.push(["removed", name]); return p.removed; },
        async confirmUpdate(name) { p.asked.push(["update", name]); return p.update; }
    };
    return p;
}

/** Starts a fake server and returns helpers to build devices. */
async function setup(opts = {}) {
    const fake = new FakeGitHub(opts);
    fake.addToken(TOKEN);
    await fake.start();
    /** One device = its own project store, sync map and service. */
    const device = (token = TOKEN) => {
        const work = new MemWorkspace();
        const mem = new Map();
        const map = new SyncMap({ getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) });
        map.load(fake.repo);
        const prompts = makePrompts();
        const provider = new GitHubProvider(fake.repo, token, "main", fake.url);
        const service = new GitService(work, provider, map, prompts);
        return { work, map, prompts, provider, service };
    };
    return { fake, device, stop: () => fake.stop() };
}

module.exports = { setup, TOKEN, MemWorkspace };
