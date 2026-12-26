// blestore.ts - the Bluetooth FileStore: PIN login (HELLO + AUTH) on top of the shared LinkFileStore
// (editor/upload/linkstore.ts), which holds the resumable file transfer and the restart.

import { BleError, BleLink } from "./bletransport";
import { E, T, hmacSha256, pinKey } from "./protocol";
import { LinkFileStore } from "../upload/linkstore";
import { ProtocolLink } from "../upload/protocol-link";

/** Asks for the PIN of a board; `wrong` is true after a rejected PIN. Returns null when the user cancels. */
export type PinProvider = (deviceName: string, wrong: boolean) => Promise<string | null>;

/**
 * HELLO + AUTH on an open link. Asks `getPin` (first with `firstTry` when given); a wrong PIN asks again.
 * Resolves with the accepted PIN so the caller can remember it.
 */
export async function authenticate(link: ProtocolLink, getPin: PinProvider, firstTry: string | null = null): Promise<string> {
    const hello = await link.sayHello();
    let pin = firstTry;
    let wrong = false;
    for (;;) {
        if (pin === null) {
            pin = await getPin(link.name, wrong);
            if (pin === null) throw new BleError("Cancelled: no PIN entered.");
        }
        const key = await pinKey(hello.salt, pin);
        const answer = await hmacSha256(key, hello.nonce);
        const reply = await link.request(T.AUTH, answer, "checking the PIN");
        if (reply[0] === 1) return pin;
        wrong = true;
        pin = null;
        if (reply[1] === 0) throw new BleError("Too many wrong PINs. Try again in 60 seconds.", E.LOCKED);
    }
}

/** FileStore speaking to a board over a Bluetooth link: the PIN challenge-response, then the shared transfer logic. */
export class BleFileStore extends LinkFileStore {
    /** PIN that worked (for the PIN store). */
    acceptedPin: string | null = null;
    /** Called with the PIN the board accepted (to remember it). */
    onAccepted: ((pin: string) => void) | null = null;

    /** `firstPin` may be a function so that a reused store tries the PIN that was saved after it was created. */
    constructor(link: BleLink, private getPin: PinProvider, private firstPin: string | null | (() => string | null) = null) {
        super(link);
    }

    protected async authenticateLink(): Promise<void> {
        this.acceptedPin = await authenticate(this.link, this.getPin, typeof this.firstPin === "function" ? this.firstPin() : this.firstPin);
        this.onAccepted?.(this.acceptedPin);
    }
}
