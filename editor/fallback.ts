// fallback.ts - download for browsers without Web Serial (Firefox, Safari): a ZIP with the
// program, the runtime library and a README that explains how to copy the files with
// any MicroPython tool (e.g. Thonny or mpremote).

import { makeZip } from "./webserial/zip";
import { RuntimeBundle, programHeader, MAIN_PY } from "./webserial/uploader";

/** Text of README.txt inside the ZIP. */
const README = `ESPBlocks Studio - manual upload

Your browser has no Web Serial support (use Chrome or Edge to upload directly).
To run the program without it:

1. Flash MicroPython (ESP32_GENERIC) onto the board once.
2. Copy the folder lib/espbits to /lib/espbits on the board.
3. Copy program.py and main.py to the root of the board's file system.
   Example with mpremote:  mpremote cp -r lib/espbits :lib/  and  mpremote cp program.py main.py :
4. Reset the board. Hold button B while powering up to skip the program (safe mode).
`;

/** Builds the ZIP content for download. */
export function buildFallbackZip(python: string, board: string, bundle: RuntimeBundle): Uint8Array {
    const files: { [path: string]: string } = {
        "README.txt": README,
        "program.py": programHeader(board) + python,
        "main.py": MAIN_PY,
        "lib/espbits/VERSION": bundle.version,
    };
    for (const rel of Object.keys(bundle.files)) files["lib/espbits/" + rel] = bundle.files[rel];
    return makeZip(files);
}

/** Triggers the browser download of a byte array. */
export function downloadBytes(name: string, bytes: Uint8Array, mime = "application/zip"): void {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}
