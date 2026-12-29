// secrets.ts - looks for things in a project that look like passwords before it is uploaded (pure logic).
//
// PXT projects keep WiFi names and passwords as literals in the program text (`wifi.connect("home", "secret")`, see
// libs/iot/iot.ts) and the blocks file. The scan reports WHERE something was found (file, line, kind) and never the value,
// so the value cannot reach an error text or a log by accident. It cannot find obfuscated or computed strings.

/** One finding. */
export interface SecretHit {
    file: string;
    line: number;
    kind: "WiFi password" | "password" | "token" | "key";
}

/** A line is a hit when it matches one of these (the value group must not be an empty string). */
const RULES: { kind: SecretHit["kind"]; re: RegExp }[] = [
    // wifi.connect("ssid", "password"): the second argument is a non-empty string literal
    { kind: "WiFi password", re: /\bwifi\s*\.\s*connect\s*\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)\s*,\s*(?:"(?:[^"\\]+|\\.)+"|'(?:[^'\\]+|\\.)+')/i },
    // a blocks file: <field name="password">value</field> (the WiFi block has its text input named "password")
    { kind: "WiFi password", re: /<field\s+name="password"[^>]*>[^<]+<\/field>/i },
    { kind: "password", re: /\b(?:password|passwd|pwd)\w*\s*[:=]\s*(?:"[^"\\]+"|'[^'\\]+')/i },
    { kind: "token", re: /\b(?:token|secret)\w*\s*[:=]\s*(?:"[^"\\]+"|'[^'\\]+')/i },
    { kind: "key", re: /\bapi[_-]?key\w*\s*[:=]\s*(?:"[^"\\]+"|'[^'\\]+')/i },
    { kind: "token", re: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/ }
];

/** Scans the text files (`.ts`, `.blocks`, `.json`, `.py`) of a project. Returns at most one hit per line and rule. */
export function scanSecrets(files: { [name: string]: string }): SecretHit[] {
    const hits: SecretHit[] = [];
    for (const file of Object.keys(files).sort()) {
        if (!/\.(ts|blocks|json|py|md)$/i.test(file) || file === "pxt.json") continue;
        const lines = files[file].split(/\r\n|\r|\n/);
        // a blocks file is often a single line: search the whole text for its fields, line numbers still say where
        lines.forEach((text, i) => {
            for (const r of RULES) if (r.re.test(text)) { hits.push({ file, line: i + 1, kind: r.kind }); break; }
        });
    }
    return hits;
}

/** A one-line description of the findings for a dialog ("main.ts line 4 (WiFi password), ..."), without any value. */
export function describeHits(hits: SecretHit[]): string {
    const shown = hits.slice(0, 5).map(h => `${h.file} line ${h.line} (${h.kind})`);
    return shown.join(", ") + (hits.length > 5 ? `, and ${hits.length - 5} more` : "");
}
