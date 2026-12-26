// pin-store.ts - remembers the Bluetooth PIN of each board in the browser (localStorage).
//
// Keys: espblocks.ble.<device name> per board, espblocks.ble.pending for a PIN that was just generated over
// USB and is not yet bound to a board name (the name ESPBlocks-XXXX is only known after the first Bluetooth
// connection). The PIN protects against passers-by, not against someone who can read this browser profile.

/** The part of the Storage API we use. */
export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    key?(index: number): string | null;
    readonly length?: number;
}

const PREFIX = "espblocks.ble.";
const PENDING = PREFIX + "pending";

/** PIN storage that never throws (private mode / blocked storage just means "not remembered"). */
export class PinStore {
    constructor(private storage: StorageLike | null) { }

    private read(key: string): string | null {
        try { return this.storage ? this.storage.getItem(key) : null; } catch (e) { return null; }
    }

    private write(key: string, value: string | null): void {
        try {
            if (!this.storage) return;
            if (value === null) this.storage.removeItem(key); else this.storage.setItem(key, value);
        } catch (e) { /* ignore */ }
    }

    /** PIN saved for this board, else the pending one, else null. */
    get(deviceName: string): string | null {
        return this.read(PREFIX + deviceName) || this.read(PENDING);
    }

    /** Saves the PIN for a board and clears the pending one. */
    set(deviceName: string, pin: string): void {
        this.write(PREFIX + deviceName, pin);
        this.write(PENDING, null);
    }

    /** Remembers a freshly generated PIN until the first connection tells the board's name. */
    setPending(pin: string): void {
        this.write(PENDING, pin);
    }

    /** Pending PIN (shown to the user once). */
    pending(): string | null {
        return this.read(PENDING);
    }

    /** Forgets the PIN of one board. */
    forget(deviceName: string): void {
        this.write(PREFIX + deviceName, null);
    }

    /** True when this editor ever enabled Bluetooth upload (a PIN is saved or pending). */
    hasAny(): boolean {
        if (this.read(PENDING)) return true;
        try {
            const s = this.storage;
            if (!s || !s.key || s.length === undefined) return false;
            for (let i = 0; i < s.length; i++) if ((s.key(i) || "").startsWith(PREFIX)) return true;
        } catch (e) { /* ignore */ }
        return false;
    }

    /** Forgets every PIN. */
    clear(): void {
        const s = this.storage;
        try {
            if (!s || !s.key || s.length === undefined) return;
            const keys: string[] = [];
            for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k && k.startsWith(PREFIX)) keys.push(k); }
            keys.forEach(k => s.removeItem(k));
        } catch (e) { /* ignore */ }
    }
}
