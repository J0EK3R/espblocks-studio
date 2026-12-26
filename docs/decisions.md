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

## D6 Transport framework, ESP-NOW upload and Radio blocks (task 204)

* **Framework instead of a second copy of BLE.** Board: `_xport.py` (`Transport` base, registry, one service thread, shared
  hooks and console tee `_console.py`); BLE is now a plugin (`_ble.py`). Editor: `TransportPlugin` registry
  (`editor/transport/`), `ProtocolLink` / `LinkFileStore` shared by BLE and the secure channel link. BLE and USB behave as before
  (203 tests unchanged). Boards list their transports in `TRANSPORTS` (`HAS_BLE` is derived). See `docs/how-to-add-a-transport.md`.
* **ESP-NOW through a radio stick**, because browsers have no ESP-NOW: a second board relays over Web Serial
  (`docs/espnow-bridge-protocol.md`). No cable per board, no router.
* **End-to-end secure channel, no PMK/LMK.** ESP-NOW's own encryption does not cover broadcast, is limited to 6-10 encrypted
  peers, needs per-peer keys and ends at the stick. AES-256-CTR + HMAC-SHA256 with a two-nonce handshake from a PBKDF2 master key
  (`docs/secure-channel.md`) works for any transport, including the planned WiFi / MQTT.
* **Trusted sessions:** the protocol session runs with `trusted=True` over the secure channel (no PIN challenge), one message =
  one frame (`max_frame` 200), window acks are asked again with a sync frame after 1.5 s (lossy link, up to 4 times).
* **Connection choice:** the stored key `espblocks.connection` is global and now holds a transport id. USB only = no chooser; one
  ready wireless transport plus USB = the chooser; a remembered choice wins; a single ready transport is used.
* **Stick selection:** Web Serial cannot name ports, the stick is remembered by USB vid/pid, the browser port chooser decides
  when that is ambiguous. The raw REPL entry sends three Ctrl-C so a stick leaves its role.
* **Radio blocks (`libs/radio`)** use ESP-NOW broadcast with a software group filter; the radio is started lazily by the first
  radio call or upload transport and shared (`_enowcore`), guarded by `WIFI_MIN_FREE` = 30000 bytes of heap.
* **RAM numbers are a gate, not measured:** ESP-NOW + secure channel + upload session must be measured on hardware
  (`docs/hardware-test.md` items 54+). If a `MemoryError` shows up, lower `_sched.MAX_WORKERS` to 6 while radio upload is enabled.
* **Defaults per board:** iot:bit and Matrix-bit `("ble", "espnow")`, Web-bit V2 `("espnow",)` (no Bluetooth), Fox:bit `("ble", "espnow")`. Both are opt-in over USB.
* **Unverified on hardware:** `sta.config(channel=)` while WiFi is active, power management, calling the ESP-NOW API from the service
  thread, the stick's binary stdin/stdout through `sys.stdin.buffer` / `sys.stdout.buffer`.
* **Part B (WiFi / MQTT upload)** is planned on the same framework: a new transport and plugin reusing the secure channel.

### D6 addendum: MQTT relay upload (task 204 part B)

* **Broker relay, own browser client.** Browser `wss://` and board plain TCP meet at one broker; the secure channel of Part A runs
  unchanged over topics `<root>/<channel>/<board id>/{hello,req,res}`. The browser client is ~200 lines (`editor/mqtt/mqtt-ws.ts`),
  not mqtt.js (bundle size, Node polyfills, licence surface); QoS 0 everywhere (TCP is ordered, the transfer protocol repairs the rest).
* **Presence = retained authenticated hello + last will.** The hello carries the same body and tag as an ESP-NOW beacon, so a broker
  operator cannot forge a presence for a code it does not know; the offline will is unauthenticated (it can only hide a board).
* **Board plain TCP**, no TLS (about 40 KB RAM); wss is enforced in the browser except for localhost.
* **WiFi password only over USB**, in `/mqtt.json` next to the master key; never stored in the browser; the upload protocol cannot
  read or write it (path whitelist). The user's `wifi` / `mqtt` blocks keep their own state; the upload service owns a default network
  (`wifi.set_default`) that is joined again after `wifi.disconnect()`; a program's own `wifi.connect(other)` wins while it runs.
* **Defaults per board:** `mqtt` is in `TRANSPORTS` of all three boards (opt-in over USB like the others). Frame 600 bytes, window 8.
* **RAM gate unchanged:** WiFi + lwIP + client ~55-65 KB; below `WIFI_MIN_FREE` (30 KB free) the service waits and retries instead of
  starting. Numbers still to be measured (hardware items 67+); BLE + WiFi on boards without PSRAM may be too tight.
* **Live check:** `npm run test:live-mqtt` (opt-in, needs `ESPB_LIVE_WSS` and `ESPB_LIVE_TCP`) ran against `broker.hivemq.com` with the real
  board code over TCP and the editor client over wss.
