// identity.ts - the guard against writing to the wrong board (task 224, review B1/B2).
//
// A device chosen from the list is a promise: "this is board <id>". USB ports and Bluetooth device handles can point to ANOTHER
// board than the list remembers (port indexes shift when a cable is unplugged; two boards can share a Bluetooth name). So every
// transport that has no authenticated link of its own reads the factory id from the connected board and compares it with the
// target BEFORE anything is written, restarted or shown as a console. A board that cannot report its id (old runtime, empty
// flash) is only used after the user confirmed it.

import { DeviceStore, isFactoryId } from "./device-store";

/** The connected board is not the board the list entry stands for. Nothing was written. */
export class BoardMismatchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BoardMismatchError";
    }
}

/** Name of a board for messages: the list's name when the id is known there, else the id. */
export function nameOfBoard(store: DeviceStore | undefined, id: string): string {
    const d = store?.get(id);
    return d ? `${store!.displayName(d)} (${id})` : id;
}

/**
 * Compares the id the board reported with the id of the target. Returns normally when they are equal or when the user
 * confirmed a board that cannot tell its id; throws BoardMismatchError otherwise. `reported` is validated here: anything that
 * is not a 12 digit hex id counts as "cannot tell".
 */
export async function checkBoardId(opts: {
    expectedId: string; expectedLabel: string; reported: string | null | undefined; store?: DeviceStore;
    confirm?: (text: string) => Promise<boolean>; what: string;
}): Promise<void> {
    const reported = opts.reported && isFactoryId(opts.reported.toLowerCase()) ? opts.reported.toLowerCase() : "";
    if (reported && reported === opts.expectedId) return;
    if (reported) {
        throw new BoardMismatchError(`This ${opts.what} belongs to ${nameOfBoard(opts.store, reported)}, not to ${opts.expectedLabel} (${opts.expectedId}). Nothing was written.`);
    }
    const ok = opts.confirm ? await opts.confirm(`The board on this ${opts.what} cannot tell which board it is (old runtime or empty board). Is it ${opts.expectedLabel}? Nothing is written unless you confirm.`) : false;
    if (!ok) throw new BoardMismatchError(`The board on this ${opts.what} cannot tell which board it is, so it was not used for ${opts.expectedLabel}. Nothing was written.`);
}
