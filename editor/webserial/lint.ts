// lint.ts - finds constructs in the generated Python that the device runtime cannot run.
//
// PXT's Python view maps JavaScript String/Array helpers to methods that do not exist on
// MicroPython's str/list (see docs/architecture.md, decision D1). The editor reports them
// before upload so that the student gets a clear message instead of an AttributeError.

/** One problem found in the program text. */
export interface LintIssue {
    line: number;
    method: string;
    message: string;
}

/** Method names PXT emits that MicroPython str/list objects do not have. */
const UNSUPPORTED: { [name: string]: string } = {
    char_at: "text 'char at' is not supported on the board yet",
    char_code_at: "'char code at' is not supported on the board yet",
    substr: "'substring' is not supported on the board yet",
    index_of: "'index of' is not supported on the board yet",
    to_upper_case: "'to upper case' is not supported on the board yet",
    to_lower_case: "'to lower case' is not supported on the board yet",
    remove_at: "'remove at' on arrays is not supported on the board yet",
    remove_element: "'remove element' on arrays is not supported on the board yet",
    insert_at: "'insert at' on arrays is not supported on the board yet",
    for_each: "array 'for each' callbacks are not supported on the board yet",
    is_empty: "'is empty' on text is not supported on the board yet",
    replace_all: "'replace all' on text is not supported on the board yet",
};

/** Returns all unsupported method calls in the Python text. */
export function lintPython(python: string): LintIssue[] {
    const issues: LintIssue[] = [];
    python.split("\n").forEach((text, i) => {
        const code = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');   // ignore string contents
        for (const m of code.matchAll(/\.([a-z_]+)\(/g)) {
            if (UNSUPPORTED[m[1]]) issues.push({ line: i + 1, method: m[1], message: UNSUPPORTED[m[1]] });
        }
    });
    return issues;
}
