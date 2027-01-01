# Pinned tool versions

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 24.24.0 | required by pxt-core 13.3.3 (`engines node >= 24`); tarball sha256 `e18f625c...` |
| pxt-core | 13.3.3 | pinned exactly (also via `overrides`) |
| TypeScript | 4.8.3 | the version pxt-core 13.3.3 is built against |
| playwright-core | 1.65.2 | Chromium revision 1255; needs the usual shared libraries (nspr, nss, ...) |
| MicroPython unix port | v1.29.0 | built from the git tag, sha `0fd6c571...`; used for the runtime tests. Build it with `make MICROPY_PY_THREAD_GIL=1`: the ESP32 has the GIL, the unix default has not and loses list entries between threads |
| Python | 3.12.3 | pytest 9.2.0 for the CPython side of the runtime tests |

Local layout used by the developer machine: Node in `~/tools/node-v24.24.0`, MicroPython in
`~/tools/micropython-v1.29.0/bin/micropython`, a Python venv with pytest in `~/tools/pyvenv`.
Chromium needs `LD_LIBRARY_PATH` to point to the extracted shared libraries when they are not installed system wide.

## Browser flasher (pinned)

| Item | Version | Notes |
| --- | --- | --- |
| esptool-js | 0.8.0 | Apache-2.0, devDependency pinned exactly; its `bundle.js` is served as `vendor/esptool-js.js` |
| MicroPython firmware, chip ESP32 | v1.29.0 `ESP32_GENERIC-20260824-v1.29.0.bin` | MIT, 1790544 bytes, SHA-256 `e67ad6015a0a504c1fec9aa9bbf589d0432ed28e62546f4f8dd8a147f8bd95f6`, written at 0x1000 |
| MicroPython firmware, chip ESP32-S2 | v1.29.0 `ESP32_GENERIC_S2-20260824-v1.29.0.bin` | MIT, 1535312 bytes, SHA-256 `c7e30ea6978437432cbb6233886a8037db766e84d6ae844acb6ed20d00cf5873`, written at 0x1000 (Web-bit V2) |

The pins live in `scripts/firmware.json` (one entry per chip family; also compiled into the editor, which verifies the hash in the browser). The flasher picks the image by the detected chip. The
build downloads the file from micropython.org into `.cache/firmware/` (git-ignored), verifies it and copies it into the
site. To update: change `scripts/firmware.json` (version, file, url, size, sha256) and this table.

## Studio version

The version of ESPBlocks Studio itself is `version` in `package.json` (and the matching two lines of `package-lock.json`); it is the only
place to edit. PXT shows it in Settings, About; the page shows `v<version>` in the header; tap or click it for the short git commit and the
build date. `scripts/build-version.js` adds commit and date at build time into `editor/version.generated.ts` (git-ignored; without git it
uses `$GITHUB_SHA` or "unknown", `$SOURCE_DATE_EPOCH` fixes the date for reproducible builds).

How to raise it: bump the version with every release to `main` that users notice, in `package.json` and `package-lock.json` in the same
commit. Patch (0.5.0 to 0.5.1) = fix, minor (0.5.x to 0.6.0) = new feature. Changes nobody sees (docs, tests, refactoring) need no bump.
`test/e2e/header.test.js` checks that the label equals `package.json`.

## Changes by version (short)

| Version | Change |
| --- | --- |
| 0.11.0 | "Choose your hardware": chip, flash, speed score and free RAM on the cards and a **Details** link to `docs/boards/`; one page per bundled extension and working **Learn More** links (and Help button) in the Extensions dialog; benchmark `runtime/bench/` |
| 0.12.0 | The projects of the connected repository are shown as their own group of cards on the home page (dashed border, cloud, "In repository", Open button); a check mark in the Repository dialog switches them on and off (`docs/git-storage.md`); on local project cards the buttons moved below the name, which now gets the full card width (long names end with an ellipsis, the tooltip has the full name) |
| 0.13.0 | Projects can be deleted in the GitHub repository too: the trash can of a stored project asks "Only on this device" / "On this device and in the repository", repository cards have a trash button; one commit removes the project folder, repository first, then the device (`docs/git-storage.md`, Deleting) |
| 0.13.1 | Cause of the FINISH failure of the Bluetooth upload on real boards fixed: FINISH answered the write only after the chip had reset, so the browser failed the last step of every upload ("NetworkError") although the files were on the board. The runtime now resets from its service thread after the write was answered (a requested reset is never lost and never postponed, no writes are accepted meanwhile); the editor also accepts the old runtime's behaviour when the reply arrived, and repeats a rejected `gatt.connect()` once (`docs/ble-protocol.md`, Restart). Not reproduced and still open: the "Timeout while reading a file" seen in task 224 |
| 0.14.0 | The device list is prominent: **Devices (n)** in the header (also on the home page), a card dialog with the board photo and the badges USB, BLE, Radio, WiFi and MQTT per board (list view as before, remembered), a **My devices** strip on the home page and a chip with photo and badges of the upload target in the project header, with a popover (`docs/devices.md`, Transport badges) |
| 0.15.0 | **Add device** in the Devices dialog: a board is added over USB, Bluetooth, WiFi or Radio without uploading a program (reads id, board type and runtime version; empty boards get a Flash offer; `docs/devices.md`, Adding a board) |
| 0.15.1 | Fix of two timing-dependent tests that kept CI red: a failed upload attempt whose connection does not close in time now always marks the board stuck (no retry over the next transport, whichever timer ended first), and the "no target, no chip" e2e test seeds no target |
| 0.15.2 | Two hint texts corrected: Add device over USB no longer claims a program was stopped when it may not have been running, and the "Bluetooth not available" reason now fits the cause (insecure page, iPhone / iPad, Firefox, Safari, Android, Linux flag, other) |
| 0.16.0 | **Add device** also on the home page: in the **My devices** strip, which now stays visible without devices (title, one line, the button), same chooser as in the Devices dialog |
| 0.16.1 | The home page no longer shows a large empty space between the **My devices** strip and **My Projects** (the header height was reserved twice) |
| 0.17.0 | **Install runtime without flashing:** Add device over USB offers **Install runtime** (or **Install this studio's runtime** when the board has a different one) for a board that already runs MicroPython: only the runtime is written, nothing is erased, no program is uploaded, your files stay (a `/main.py` of your own is saved as `/main_backup.py` first); the flasher dialog has **Install runtime only (no flash)** too. The flash stays the way for a board without MicroPython |
