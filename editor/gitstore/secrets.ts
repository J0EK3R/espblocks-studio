// secrets.ts - looks for things in a project that look like passwords before it is uploaded (pure logic, a heuristic).
//
// PXT projects keep WiFi names and passwords as literals in the program text (`wifi.connect("home", "secret")`, see
// libs/iot/iot.ts) and in the blocks file, where the WiFi block stores them as
//   <value name="password"><shadow type="text"><field name="TEXT">secret</field></shadow></value>
// (verified against a main.blocks written by the real editor: test/gitstore/fixtures/wifi.main.blocks).
// The scan reports WHERE something was found (file, line, kind) and never the value, so the value cannot reach an error text or
// a log by accident. It cannot find obfuscated or computed strings; the match is on the whole file text, so a call split over
// several lines is found too.

/** One finding. */
export interface SecretHit {
    file: string;
    line: number;
    kind: "WiFi password" | "password" | "token" | "key";
}

/** A non-empty string literal: "..." or '...' or `...` (a template with only ${} is still counted), also "a" + "b". */
const LIT = "(?:\"(?:[^\"\\\\\\n]|\\\\.)+\"|'(?:[^'\\\\\\n]|\\\\.)+'|`[^`]+`)";
/** Any argument expression that is a literal or a name. */
const ARG = "(?:\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|`[^`]*`|[\\w$.]+)";

/** The rules; each is searched in the whole file text. */
const RULES: { kind: SecretHit["kind"]; re: RegExp }[] = [
    // wifi.connect(ssid, "password"): the second argument is a non-empty literal (also over several lines)
    { kind: "WiFi password", re: new RegExp("\\bwifi\\s*\\.\\s*connect\\s*\\(\\s*" + ARG + "\\s*,\\s*" + LIT, "gi") },
    // the WiFi block in a blocks file (also a plain text block instead of a shadow)
    { kind: "WiFi password", re: /<value\s+name="password"\s*>\s*<(?:shadow|block)\s+type="text"\s*>\s*<field\s+name="TEXT"\s*>[^<]+<\/field>/gi },
    // a name that contains password / passwd / passphrase / pwd, assigned a non-empty literal (wifiPassword, WIFI_PASS ...)
    { kind: "password", re: new RegExp("[\\w$]*(?:password|passwd|passphrase|pwd)[\\w$]*\\s*[:=]\\s*" + LIT, "gi") },
    { kind: "password", re: new RegExp("\\b(?:pw|psk|pass|wifi_?pass)\\s*[:=]\\s*" + LIT, "gi") },
    { kind: "token", re: new RegExp("[\\w$]*(?:token|secret)[\\w$]*\\s*[:=]\\s*" + LIT, "gi") },
    { kind: "key", re: new RegExp("[\\w$]*api[_-]?key[\\w$]*\\s*[:=]\\s*" + LIT, "gi") },
    { kind: "token", re: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/g }
];

/** Line number (1-based) of a character index. */
function lineOf(text: string, index: number): number {
    let line = 1;
    for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
    return line;
}

/** Scans the text files (`.ts`, `.blocks`, `.json`, `.py`, `.md`) of a project. Each place is reported once. */
export function scanSecrets(files: { [name: string]: string }): SecretHit[] {
    const hits: SecretHit[] = [];
    for (const file of Object.keys(files).sort()) {
        if (!/\.(ts|blocks|json|py|md)$/i.test(file) || file === "pxt.json") continue;
        const seen = new Set<number>();
        for (const r of RULES) {
            r.re.lastIndex = 0;
            for (let m = r.re.exec(files[file]); m; m = r.re.exec(files[file])) {
                const line = lineOf(files[file], m.index);
                if (!seen.has(line)) { seen.add(line); hits.push({ file, line, kind: r.kind }); }
                if (m[0].length === 0) r.re.lastIndex++;
            }
        }
    }
    return hits.sort((a, b) => a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1);
}

/** A one-line description of the findings for a dialog ("main.ts line 4 (WiFi password), ..."), without any value. */
export function describeHits(hits: SecretHit[]): string {
    const shown = hits.slice(0, 5).map(h => `${h.file} line ${h.line} (${h.kind})`);
    return shown.join(", ") + (hits.length > 5 ? `, and ${hits.length - 5} more` : "");
}
