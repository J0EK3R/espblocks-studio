// boards-docs.js - single source of truth for the board facts shown in "Choose your hardware" and in docs/boards/.
//
// Inputs:  docs/boards/boards.json        chip, cores, memory, wireless ... per board (hand-written, `verified` lists the facts
//                                         that were read from a real board)
//          docs/boards/bench-results.json raw numbers of runtime/bench/bench.py (committed measurements)
// Outputs: card.description of libs/hw---<id>/pxt.json, the generated blocks of docs/boards/<id>.md (between
//          `<!-- BEGIN specs -->` and `<!-- END specs -->`) and of docs/boards/README.md (`overview`).
//
// Usage:   node scripts/boards-docs.js --write   rewrites the generated parts
//          node scripts/boards-docs.js --check   exits 1 when something is out of date (called by scripts/build.sh)
//
// The speed score is MEASURED, not computed from the data sheet: per kernel the board's median time is compared with the
// reference board (iot:bit = 100); the score is 100 times the geometric mean of the four speed ratios, rounded to two
// significant figures. A board without a measurement shows "not measured" and never gets an estimate.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DOCS = path.join(ROOT, "docs", "boards");
const DATA = JSON.parse(fs.readFileSync(path.join(DOCS, "boards.json"), "utf8"));
const RESULTS = JSON.parse(fs.readFileSync(path.join(DOCS, "bench-results.json"), "utf8"));
/** The four kernels of runtime/bench/bench.py, in the order of the geometric mean. */
const KERNELS = ["int", "float", "collections", "calls"];

/** Median of a number list (mean of the middle pair for an even count). */
function median(values) {
    const s = [...values].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Rounds to two significant figures (the precision a score deserves). */
function sig2(x) { return Number(x.toPrecision(2)); }

/** Ids of the boards in the order of boards.json. */
function boardIds() { return Object.keys(DATA.boards); }

/** The valid runs (speed mode) of a board in bench-results.json, [] when it was not measured. */
function runsOf(id) {
    const rec = RESULTS.boards[id];
    return rec && rec.runs ? rec.runs : [];
}

/** Median over the runs of the per-run kernel medians {int, float, ...} in microseconds, or null without runs. */
function kernelMedians(id) {
    const runs = runsOf(id);
    if (!runs.length) return null;
    const out = {};
    for (const k of KERNELS) out[k] = median(runs.map(r => r.kernels[k].median));
    return out;
}

/** Score of one kernel-median table against the reference table: 100 * geometric mean of ref / board over the kernels. */
function scoreOf(table, ref) {
    const product = KERNELS.reduce((p, k) => p * (ref[k] / table[k]), 1);
    return 100 * Math.pow(product, 1 / KERNELS.length);
}

/**
 * Speed result of a board: {score, low, high, runs} (score rounded to 2 significant figures, low / high = lowest and
 * highest score of a single run, same rounding) or null when the board was not measured.
 */
function speed(id) {
    const table = kernelMedians(id), ref = kernelMedians(DATA.reference);
    if (!table || !ref) return null;
    const perRun = runsOf(id).map(r => scoreOf(Object.fromEntries(KERNELS.map(k => [k, r.kernels[k].median])), ref));
    return { score: sig2(scoreOf(table, ref)), low: sig2(Math.min(...perRun)), high: sig2(Math.max(...perRun)), runs: perRun.length };
}

/** Free heap in whole KB after gc.collect() (runtime/bench/heap.py): `withRuntime` = with the ESPBlocks runtime imported. null when not measured. */
function freeKB(id, withRuntime) {
    const rec = RESULTS.boards[id];
    const values = ((rec && rec.heaps) || []).map(h => withRuntime ? h.runtime : h.plain).filter(v => typeof v === "number" && v > 0);
    return values.length ? Math.floor(median(values) / 1024) : null;
}

/** "?" when the fact was not read from a real board (see `verified` in boards.json); used in the overview table, not on the cards. */
function flag(id, fact) { return DATA.boards[id].verified.includes(fact) ? "" : "?"; }

/** Non-breaking space: keeps a number and its unit on one line in the card text. */
const NB = "\u00a0";

/** Flash and PSRAM part of the card, e.g. "4 MB flash" or "4 MB flash + 2 MB PSRAM" (as documented, no confirmation marks). */
function memoryText(id) {
    const b = DATA.boards[id];
    let text = `${b.flashMB}${NB}MB flash`;
    if (b.psramMB) text += ` + ${b.psramMB}${NB}MB PSRAM`;
    return text;
}

/** Plural-aware core count text. */
function coresText(id) { const n = DATA.boards[id].cores; return `${n} core${n === 1 ? "" : "s"}`; }

/** Free RAM for the card: boards whose MicroPython heap lives in PSRAM say so (the number is not comparable otherwise). */
function ramText(id, kb) {
    return DATA.boards[id].heapInPsram ? `${(kb / 1024).toFixed(1)}${NB}MB free RAM (PSRAM)` : `${kb}${NB}KB free RAM`;
}

/**
 * The description of the board card: chip, cores, memory, measured speed and free RAM (no braces: PXT localises the text).
 * The values are the documented ones; whether the board confirmed them is shown on the details page. A board without a
 * measurement says "Speed: not measured yet" once.
 */
function cardText(id) {
    const b = DATA.boards[id], s = speed(id), ram = freeKB(id, true);
    const parts = [b.chip, coresText(id), memoryText(id)];
    if (s) parts.push(`Speed ${s.score}`, ram !== null ? ramText(id, ram) : "free RAM not measured");
    else parts.push("Speed: not measured yet");
    return parts.join(" \u00b7 ");
}

/** Short statement of how sure a fact is, used in the spec table. */
function status(id, fact, note) {
    const b = DATA.boards[id];
    if (b.verified.includes(fact)) return "read from the board";
    return (b.notes && b.notes[fact]) || note;
}

/** The generated spec table of one board page (Markdown, no trailing newline). */
function renderSpecTable(id) {
    const b = DATA.boards[id], s = speed(id), plain = freeKB(id, false), ram = freeKB(id, true), rec = RESULTS.boards[id];
    const rows = [
        ["Chip", `${b.chip}, ${coresText(id)}, up to ${b.clockMHz} MHz`, status(id, "chip", "not confirmed on the board (module marking / vendor data)")],
        ["RAM", `${b.sramKB} KB SRAM`, "data sheet of the chip"],
        ["Free heap for programs", ram !== null ? `${ram} KB with the ESPBlocks runtime loaded (${plain} KB without)${DATA.boards[id].heapInPsram ? ", the heap lives in the PSRAM" : ""}` : "not measured", ram !== null ? "measured, `gc.mem_free()` after `gc.collect()`" : "no measurement yet"],
        ["Flash", `${b.flashMB} MB`, status(id, "flash", "not confirmed on the board (chip marking / vendor data)")],
        ["PSRAM", b.psramMB ? `${b.psramMB} MB` : "none", status(id, "psram", b.psramMB ? "not confirmed on the board (vendor data)" : "not confirmed on the board (none seen on the photos)")],
        ["Wireless", b.wireless.join(", "), "chip data"],
        ["USB", b.usb, "photo or board"],
        ["Display", b.display, "see the pin page"],
        ["Speed score", s ? `${s.score} (${s.low === s.high ? `all ${s.runs} runs gave the same score` : `${s.runs} runs, single runs ${s.low} to ${s.high}`}; ${DATA.boards[DATA.reference].title} = 100)` : "not measured", s ? `measured ${rec.date} with MicroPython ${rec.micropython} at ${rec.cpuMHz} MHz (its default clock)` : "no measurement yet"]
    ];
    return ["| Item | Value | How sure |", "| --- | --- | --- |", ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n");
}

/** The generated overview table of docs/boards/README.md. */
function renderOverview() {
    const head = ["Board", "Chip", "Cores", "Flash", "PSRAM", "Free heap", "Speed score"];
    const rows = boardIds().map(id => {
        const b = DATA.boards[id], s = speed(id), ram = freeKB(id, true);
        return [`[${b.title}](${id}.md)`, `${b.chip}${flag(id, "chip")}`, `${b.cores} at ${b.clockMHz} MHz`, `${b.flashMB} MB${flag(id, "flash")}`,
            b.psramMB ? `${b.psramMB} MB${flag(id, "psram")}` : "none", ram !== null ? (b.heapInPsram ? `${(ram / 1024).toFixed(1)} MB (in PSRAM)` : `${ram} KB`) : "not measured", s ? String(s.score) : "not measured"];
    });
    return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n");
}

/** Replaces the text between `<!-- BEGIN name -->` and `<!-- END name -->` in `text`; throws when the markers are missing. */
function replaceBlock(text, name, body, file) {
    const re = new RegExp(`(<!-- BEGIN ${name} -->\\n)[\\s\\S]*?(<!-- END ${name} -->)`);
    if (!re.test(text)) throw new Error(`${file}: markers for block "${name}" are missing`);
    return text.replace(re, (_, a, b) => a + body + "\n" + b);
}

/**
 * Computes every file this script owns: {absolute path: new content}. The caller writes them (--write) or compares them
 * with the files on disk (--check).
 */
function expectedFiles() {
    const out = {};
    for (const id of boardIds()) {
        const page = path.join(DOCS, `${id}.md`);
        out[page] = replaceBlock(fs.readFileSync(page, "utf8"), "specs", renderSpecTable(id), page);
        const pxt = path.join(ROOT, "libs", `hw---${id}`, "pxt.json");
        const json = JSON.parse(fs.readFileSync(pxt, "utf8"));
        json.card.description = cardText(id);
        out[pxt] = JSON.stringify(json, null, 4) + "\n";
    }
    const readme = path.join(DOCS, "README.md");
    out[readme] = replaceBlock(fs.readFileSync(readme, "utf8"), "overview", renderOverview(), readme);
    return out;
}

/** Command line: --write or --check. */
function main(argv) {
    const files = expectedFiles();
    const stale = Object.keys(files).filter(f => fs.readFileSync(f, "utf8") !== files[f]);
    if (argv.includes("--write")) {
        for (const f of stale) fs.writeFileSync(f, files[f]);
        console.log(`boards-docs: ${stale.length} file(s) updated`);
    } else if (argv.includes("--check")) {
        if (stale.length) {
            console.error("boards-docs: out of date (run `node scripts/boards-docs.js --write`):\n  " + stale.map(f => path.relative(ROOT, f)).join("\n  "));
            process.exit(1);
        }
        console.log("boards-docs: up to date");
    } else {
        console.error("usage: node scripts/boards-docs.js --write | --check");
        process.exit(2);
    }
}

module.exports = { median, sig2, scoreOf, speed, freeKB, cardText, renderSpecTable, renderOverview, replaceBlock, expectedFiles, boardIds, DATA, RESULTS, KERNELS };
if (require.main === module) main(process.argv.slice(2));
