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
