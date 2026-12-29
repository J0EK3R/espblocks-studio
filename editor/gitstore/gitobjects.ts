// gitobjects.ts - git object hashes computed in the browser (blob and tree SHA-1, exactly as git does).
//
// Why: the studio compares a local project with the repository WITHOUT downloading anything. GitHub names every folder by the
// SHA-1 of its tree object; computing the same hash from the local files tells at once whether the two are equal. The spike
// (task 222) verified that the locally computed blob, folder and sub-tree shas equal GitHub's, including sub-folders.
//
// Pure module: only WebCrypto (crypto.subtle), no DOM, runs in the browser and in node (tests).

/** One entry of a git tree object. */
export interface TreeEntry {
    name: string;
    /** "100644" for a file, "40000" for a folder (the form git writes into the object). */
    mode: string;
    /** Hex sha of the blob or sub-tree. */
    sha: string;
}

const encoder = new TextEncoder();

/** UTF-8 bytes of a string. */
export function utf8(text: string): Uint8Array {
    return encoder.encode(text);
}

/** Lower-case hex of bytes. */
export function toHex(bytes: Uint8Array): string {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

/** The bytes of a hex string. */
export function fromHex(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
}

/** Concatenates byte arrays. */
function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** SHA-1 of bytes as hex. */
export async function sha1Hex(bytes: Uint8Array): Promise<string> {
    return toHex(new Uint8Array(await crypto.subtle.digest("SHA-1", bytes)));
}

/** The git blob sha of a text file (`sha1("blob <bytes>\0" + bytes)`). */
export async function blobSha(content: string): Promise<string> {
    const body = utf8(content);
    return sha1Hex(concat([utf8(`blob ${body.length}\0`), body]));
}

/** Compares two byte arrays lexicographically. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
}

/** The sort key git uses: the name bytes, a folder compared as `name/`. */
function sortKey(e: TreeEntry): Uint8Array {
    return utf8(e.mode === "40000" ? e.name + "/" : e.name);
}

/** The git tree sha of a list of entries (sorted here, the caller does not have to). */
export async function treeSha(entries: TreeEntry[]): Promise<string> {
    const sorted = entries.map(e => ({ e, key: sortKey(e) })).sort((x, y) => compareBytes(x.key, y.key));
    const parts: Uint8Array[] = [];
    for (const { e } of sorted) parts.push(utf8(`${e.mode} ${e.name}\0`), fromHex(e.sha));
    const body = concat(parts);
    return sha1Hex(concat([utf8(`tree ${body.length}\0`), body]));
}

/**
 * The git tree sha of a folder holding the given files (`path -> text`, paths relative to the folder, `/` as separator,
 * sub-folders allowed). An empty file map gives the sha of the empty tree.
 */
export async function folderTreeSha(files: { [path: string]: string }): Promise<string> {
    const here: TreeEntry[] = [];
    const sub: { [dir: string]: { [path: string]: string } } = {};
    for (const path of Object.keys(files)) {
        const slash = path.indexOf("/");
        if (slash < 0) { here.push({ name: path, mode: "100644", sha: await blobSha(files[path]) }); continue; }
        const dir = path.slice(0, slash);
        (sub[dir] = sub[dir] || {})[path.slice(slash + 1)] = files[path];
    }
    for (const dir of Object.keys(sub)) here.push({ name: dir, mode: "40000", sha: await folderTreeSha(sub[dir]) });
    return treeSha(here);
}
