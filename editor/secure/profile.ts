// profile.ts - the access-code profile of this browser: one code (and its salt) pairs every wireless transport
// and a whole classroom of boards (docs/secure-channel.md "Access codes").
//
// The code never goes to a board: the editor derives `master = PBKDF2(code, salt)` (editor/secure/crypto.ts) and only
// the master key is written to boards. A pairing string `espb1:<salt hex>:<code>` moves the profile to a second browser.

import { StorageLike } from "../ble/pin-store";
import { deriveMaster, hex } from "./crypto";

/** The stored access-code profile. */
export interface Profile {
    /** 16 random bytes as hex; part of the key derivation. */
    salt: string;
    /** The access code (16 base32 characters when generated, or a passphrase of at least 8 characters). */
    code: string;
}

const KEY = "espblocks.profile";
/** Base32 without the easily confused I, O, 0 and 1. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const MIN_CODE_LENGTH = 8;

/** A fresh random access code: 16 characters = 80 bits. */
export function randomCode(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b).map(x => ALPHABET[x & 31]).join("");
}

/** A fresh random salt (hex). */
export function randomSalt(): string {
    return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** Rough strength hint from the length and the character classes used: "weak" below 50 bits, "ok" below 65, else "strong". */
export function codeStrength(code: string): "weak" | "ok" | "strong" {
    const pool = (/[a-z]/.test(code) ? 26 : 0) + (/[A-Z]/.test(code) ? 26 : 0) + (/[0-9]/.test(code) ? 10 : 0) + (/[^a-zA-Z0-9]/.test(code) ? 32 : 0);
    const bits = pool ? code.length * Math.log2(pool) : 0;
    return bits < 50 ? "weak" : bits < 65 ? "ok" : "strong";
}

/** Profile storage that never throws (blocked storage just means "not remembered"). */
export class ProfileStore {
    private cache: { salt: string; code: string; master: Uint8Array } | null = null;

    constructor(private storage: StorageLike | null) { }

    /** The saved profile or null. */
    get(): Profile | null {
        try {
            const raw = this.storage?.getItem(KEY);
            const p = raw ? JSON.parse(raw) : null;
            return p && /^[0-9a-f]{32}$/.test(p.salt) && typeof p.code === "string" && p.code.length >= MIN_CODE_LENGTH ? { salt: p.salt, code: p.code } : null;
        } catch (e) { return null; }
    }

    /** Saves a profile. Rejects codes shorter than 8 characters. */
    set(profile: Profile): Profile {
        if (profile.code.length < MIN_CODE_LENGTH) throw new Error(`The access code needs at least ${MIN_CODE_LENGTH} characters.`);
        try { this.storage?.setItem(KEY, JSON.stringify(profile)); } catch (e) { /* not remembered */ }
        this.cache = null;
        return profile;
    }

    /** Creates and saves a generated profile (new code, new salt). */
    generate(): Profile {
        return this.set({ salt: randomSalt(), code: randomCode() });
    }

    /** Uses the user's own passphrase with a fresh salt. */
    setPassphrase(code: string): Profile {
        return this.set({ salt: randomSalt(), code });
    }

    /** Forgets the profile. */
    clear(): void {
        try { this.storage?.removeItem(KEY); } catch (e) { /* ignore */ }
        this.cache = null;
    }

    /** `espb1:<salt>:<code>` for a second browser, or null without a profile. */
    exportPairing(): string | null {
        const p = this.get();
        return p ? `espb1:${p.salt}:${p.code}` : null;
    }

    /** Imports a pairing string and saves it. Throws a readable error for anything else. */
    importPairing(text: string): Profile {
        const m = /^espb1:([0-9a-f]{32}):(.{8,})$/.exec(text.trim());
        if (!m) throw new Error("That is not a pairing string (it looks like espb1:<32 hex digits>:<access code>).");
        return this.set({ salt: m[1], code: m[2] });
    }

    /** The master key of the saved profile (PBKDF2 takes a moment, so it is cached). Null without a profile. */
    async master(): Promise<Uint8Array | null> {
        const p = this.get();
        if (!p) return null;
        if (!this.cache || this.cache.salt !== p.salt || this.cache.code !== p.code) this.cache = { ...p, master: await deriveMaster(p.code, p.salt) };
        return this.cache.master;
    }
}
