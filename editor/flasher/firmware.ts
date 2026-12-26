// firmware.ts - obtaining and verifying the MicroPython image the flasher writes.
//
// The pinned official ESP32_GENERIC image is hosted by the site itself (micropython.org sends no CORS
// headers, and the page must not talk to third parties). Its SHA-256 is compiled into the editor
// (editor/firmware-pin.generated.ts, from scripts/firmware.json) and checked in the browser BEFORE the
// board is touched. A user-chosen local .bin is only sanity-checked (it cannot be pinned).

import { sha256Hex } from "../webserial/hash";

/** The pinned firmware, as written by scripts/build-flasher-assets.js. */
export interface FirmwarePin {
    board: string;
    version: string;
    file: string;
    url: string;
    sha256: string;
    size: number;
    /** Flash offset the image is written to (0x1000 for the ESP32). */
    offset: number;
    license: string;
}

/** A firmware image ready to be written. */
export interface FirmwareImage {
    data: Uint8Array;
    /** Human readable description, e.g. "MicroPython ESP32_GENERIC v1.29.0". */
    label: string;
    sha256: string;
    offset: number;
    /** True when the hash was checked against the pinned value. */
    pinned: boolean;
}

/** Thrown for a firmware that must not be flashed (wrong hash, not an image, download failed). */
export class FirmwareError extends Error { }

/** First byte of every ESP32 application / bootloader image. */
const ESP_IMAGE_MAGIC = 0xE9;
/** Smaller images cannot be a MicroPython firmware (a real one is about 1.7 MB). */
const MIN_FIRMWARE_BYTES = 100 * 1024;
/** Largest image that fits below the 4 MB default flash size. */
const MAX_FIRMWARE_BYTES = 4 * 1024 * 1024;

/** Downloads the bundled firmware and verifies size and SHA-256 against the pin. */
export async function loadBundledFirmware(pin: FirmwarePin, baseUrl: string, fetchFn: typeof fetch = fetch): Promise<FirmwareImage> {
    let data: Uint8Array;
    try {
        const res = await fetchFn(new URL("firmware/" + pin.file, baseUrl).href);
        if (!res.ok) throw new Error("HTTP " + res.status);
        data = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
        throw new FirmwareError("Could not load the bundled firmware (" + ((e as Error).message || e) + "). Check your connection or choose a local .bin file.");
    }
    const hash = await sha256Hex(data);
    if (data.length !== pin.size || hash !== pin.sha256) {
        throw new FirmwareError("The bundled firmware failed the integrity check (SHA-256 " + hash.slice(0, 12) + "... instead of " +
            pin.sha256.slice(0, 12) + "...). Nothing was written to the board.");
    }
    return { data, label: `MicroPython ${pin.board} ${pin.version}`, sha256: hash, offset: pin.offset, pinned: true };
}

/** Wraps a user-chosen file; only checks that it looks like an ESP32 image of a plausible size. */
export async function wrapLocalFirmware(data: Uint8Array, name: string, offset: number): Promise<FirmwareImage> {
    if (data.length < MIN_FIRMWARE_BYTES || data.length > MAX_FIRMWARE_BYTES || data[0] !== ESP_IMAGE_MAGIC) {
        throw new FirmwareError(`"${name}" does not look like an ESP32 MicroPython image (expected a .bin of 0.1 to 4 MB starting with 0xE9).`);
    }
    return { data, label: `local file ${name}`, sha256: await sha256Hex(data), offset, pinned: false };
}

/**
 * Picks the pinned firmware for a detected chip name ("ESP32-D0WDQ6", "ESP32-S2", ...). Returns the chip family key
 * of the table plus its pin, or undefined when no firmware exists for the chip.
 */
export function pinForChip(pins: { [chip: string]: FirmwarePin }, chipName: string): { family: string; pin: FirmwarePin } | undefined {
    const family = /^ESP32-S2/i.test(chipName) ? "ESP32-S2" : /^ESP32(?!-(S|C|H|P)\d)/i.test(chipName) ? "ESP32" : "";
    return family && pins[family] ? { family, pin: pins[family] } : undefined;
}
