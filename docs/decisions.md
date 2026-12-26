# Decisions

See `docs/architecture.md` (D1 ts2py, D2 threads, D3 board chooser). Hosting: GitHub Pages
(`https://j0ek3r.github.io/espblocks-studio/`, build with `npm run build:pages`). Execution:
MicroPython over Web Serial. Own PXT target; no Microsoft, micro:bit or Emakefun artwork.

## D4 Firmware flasher source (task 202, phase 3)

* The browser flasher uses esptool-js (Apache-2.0, pinned 0.8.0) over Web Serial and writes the official MicroPython
  `ESP32_GENERIC` image at 0x1000 after erasing the whole chip; verification is the MD5 check of esptool-js.
* **The firmware is hosted inside the GitHub Pages build** (`firmware/`), not fetched from micropython.org: that server
  sends no CORS headers (checked), and the page must work without third-party requests. MicroPython is MIT (notice in
  `THIRD_PARTY.md`). The binary is not committed: `scripts/build-flasher-assets.js` downloads it into `.cache/firmware/`
  and fails the build when the SHA-256 differs from `scripts/firmware.json`.
* The firmware is chosen by the detected chip (table in `scripts/firmware.json`): ESP32 -> `ESP32_GENERIC`,
  ESP32-S2 (Web-bit V2) -> `ESP32_GENERIC_S2`, both at 0x1000; other chips (S3, C3 ...) are refused. Adding a chip is a new table entry.
* The editor compiles the same SHA-256s in and verifies the downloaded bytes right after the chip was detected and before
  anything is read, erased or written; a mismatch aborts with the board unchanged. A user-chosen local `.bin` is allowed and only sanity checked (0xE9 header, 0.1 to
  4 MB); it is flashed to the same offset and marked "not pinned" in the log.
* The standard image carries a 4 MB partition table and keeps the flash header unchanged (`flashSize: keep`), so on the
  8 MB iot:bit the upper 4 MB stay unused. A custom 8 MB build can be flashed as local file.
* The optional backup reads the whole flash (size from `detectFlashSize`) before erasing and offers it as a download.
* After flashing, the dialog offers "Install runtime now", which reuses the raw-REPL uploader of the Download button.
* Test seam: `window.__espFlasherEsptool` replaces the esptool-js module (Playwright tests, no hardware needed).

## D5 Wireless upload over Bluetooth (task 203)

* **Web Bluetooth GATT, own binary protocol** (`docs/ble-protocol.md`), not raw REPL over BLE: per-frame CRC-32, whole-file
  SHA-256, resume by offset, authentication and flow control are impossible with the text based raw REPL. The upload logic
  (runtime version check, diff, VERSION last) is shared through a `FileStore` interface; USB (`RawReplFileStore`) is unchanged.
* **MicroPython low-level `bluetooth` module**, no aioble/asyncio: smaller, no second scheduler beside `_thread`.
* **Frames are a byte stream** (u16 length prefix, both directions, 512 byte append-mode RX buffer): one notification is
  only MTU-3 bytes and the stack may merge writes, so message boundaries cannot be the BLE packets.
* **Auth = PIN challenge-response** (HMAC-SHA256 over a fresh nonce, key SHA-256(salt + PIN)), 5 failures lock for 60 s. The
  salt is sent in HELLO so a second browser only needs the PIN. **No encryption** (Web Bluetooth cannot rely on bonding);
  documented in `docs/ble-upload.md`.
* **Opt-in over USB only** (`/ble.json`), boards with `HAS_BLE = False` (Web-bit V2) never start the radio; `/ble.json` can
  not be read or written over BLE. BLE is started first in `boot.run()` (before the safe mode check, wrapped in try/except).
* **Path whitelist** `/main.py`, `/program.py`, `/lib/espbits/**`; `.part` + rename; DATA frames carry offset + CRC; a sync
  frame (empty DATA) is acknowledged so the sender knows everything arrived; the board reports a transfer error once per
  out-of-order stretch (always for a damaged frame at the expected offset), the sender resumes there (max. 3 retries per file).
* **STAT command** (size + SHA-256) instead of reading whole files: the diff-by-content step needs hashes over a 20-byte MTU.
* **Upload ends with `machine.reset()`** after FINISH (300 ms later); the editor reconnects (up to 15 s) and signs in again so the
  console works. Console = `os.dupterm` slot 1, only forwarded to an authenticated client.
* **Connection choice:** Download keeps using USB until Bluetooth was set up in this browser (a saved or pending PIN or an explicit
  choice); only then the USB / Bluetooth chooser appears (remembered on request). This keeps the USB flow exactly as it was.
* **Timeout** of a silent transfer (30 s) is checked when the next frame arrives and on disconnect (no timer): a stalled
  connected link keeps its `.part` file until the next frame or disconnect; `.part` files are always overwritten.
* **RAM gate:** `MAX_WORKERS` stays 8 until the hardware test (item 50) shows a `MemoryError`; then use 6 while `/ble.json` is enabled.
* Runtime files are shipped as source, so Bluetooth start compiles about 22 KB of source at boot (bytecode ~5 KB for
  `_bleproto`). Pre-compiled `.mpy` files are a later optimisation.
