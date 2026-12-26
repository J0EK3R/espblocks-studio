// hash.ts - SHA-256 helper (Web Crypto, available in secure contexts and in Node).

/** Returns the lowercase hex SHA-256 of the bytes. */
export async function sha256Hex(data: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}
