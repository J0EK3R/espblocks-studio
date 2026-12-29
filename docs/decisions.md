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
  console works. Console = `os.dupterm` slot 1 (the ESP32-S2 build has no slot 1: slot 0 is used there when it is empty, otherwise the console is not forwarded and the transport still starts), only forwarded to an authenticated client.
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

## D9 USB serial on Android: own WebUSB driver (task 210)

* **Problem.** Chrome 148+ on Android has `navigator.serial`, but wired adapters only appear with Android 17 and a device that exposes
  them; on the user's tablet (Xiaomi Pad 5, Android 13) the port chooser says "no compatible devices". Chrome's documentation
  recommends WebUSB for that case.
* **Selection (`editor/usbserial/serial-api.ts`).** Android with `navigator.usb` -> WebUSB (even when `navigator.serial` exists);
  everything else -> Web Serial, unchanged. "Android" = an Android user agent, **or** (Chrome "Desktop site" mode on tablets, UA
  `X11; Linux x86_64`) Linux UA (not CrOS) + `navigator.usb` + `maxTouchPoints > 1` + a coarse PRIMARY pointer
  (`matchMedia("(pointer: coarse)")`; a Linux touch laptop has a fine primary pointer and its kernel driver owns the adapter, so it
  stays on Web Serial). The guess can be wrong, so there is a manual override: the button "Try the other USB method" (shown with an
  empty / cancelled chooser, in the Download message and the flasher dialog), stored in `localStorage["espblocks.usb"]`, or
  `?usb=webusb|serial|auto`. The button is offered after ANY failure to choose or open a port (Download, wireless setup dialogs,
  radio stick, flasher), so a desktop user who switched to WebUSB and fails at `claimInterface` (OS driver) can go back; the
  flasher's "USB method" line is a permanent toggle. If the browser reports an expired user activation (slow compile before the
  chooser in Download) a "Tap here to choose the board" button opens the chooser from its own tap. The switch only stores the setting; the next tap opens the chooser (user gesture). The flasher shows
  "USB method: ..." and logs it. One `SerialApi` is used by upload, console, flasher, the wireless setup dialogs and the
  radio stick, so there is no other `navigator.serial` access in the editor.
* **Library evaluation (nothing taken over).**
  esptool-js 0.8.0 (already pinned, Apache-2.0) ships `WebUSBSerialPort`, but only for CH340/CH341, with one 64 byte transfer in
  flight (data loss risk at 460800+ baud), no CDC-ACM (CH9102, CH343, ESP32-S2) and no unplug handling; it also cannot be used for
  the console / upload / stick. esp-web-tools (Apache-2.0) has no WebUSB drivers of its own, it uses the Web Serial API
  (and the archived google/web-serial-polyfill is CDC-ACM only). usb-serial-for-android (MIT) is a Java library: used as protocol
  reference only. No GPL code (Linux `ch341.c` was not copied). So the editor has its own small driver set (~400 lines, MIT) behind
  a SerialPort-like class.
* **Drivers.** CH340/CH341 (vendor class 0xFF; the Fox:bit): vendor requests 0xA1 init, 0x9A baud divisor + line control 8N1, 0xA4 modem
  lines (active low). CDC-ACM (class 0x02 + 0x0A): SET_LINE_CODING 0x20, SET_CONTROL_LINE_STATE 0x22. **The CH9102 of the iot:bit
  (1A86:55D4) and the CH343 (55D3) are CDC-ACM devices** (Linux shows them as ttyACM), not vendor specific, so they share the CDC driver
  with the native USB of the ESP32-S2 (303A). CP210x and FTDI boards have no WebUSB driver (desktop Web Serial still lists them).
* **Port class (`usb-serial-port.ts`).** Exactly what esptool-js `Transport`, `SerialTransport` and the stick use of a SerialPort:
  `open` / `close` (re-openable, streams created per open), `readable`, `writable`, `setSignals`, in-place `setBaudRate`, `getInfo`.
  Reads keep 4 bulk IN transfers in flight (8 packets each) and enqueue without back pressure; a stalled endpoint is cleared and read
  again; an unplug (`navigator.usb` disconnect event or a failing transfer) errors the readable stream with `NetworkError`.
  Writes are chunked to 4096 bytes. Open errors are `NetworkError` / `SecurityError` with "Failed to open serial port" so the existing
  "port busy" advice applies.
* **Reset lines.** esptool-js classic reset (`D0|R1|W|D1|R0|W|D0`) and the editor's `hardReset()` only use `setSignals`; the driver
  merges missing members with the last value, CH340 lines are active low (`0xA4` with the inverted mask), CDC sets both in one request.
  DTR and RTS are released after open (the CH340 would otherwise reset the board on every open).
* **Baud.** CH340 divisor from the 1532620800 base (errors below 0.01 % for 115200..921600). The flasher dialog defaults to 230400 on
  Android (460800 elsewhere): not hardware-tested yet, the user can raise it.
* **User gesture.** `requestDevice` runs straight from the click (only `getDevices()`, which resolves at once, precedes it). The old
  `requestPort(filters).catch(() => requestPort())` retry reopened a chooser after a cancel: removed. Desktop filters now list WCH,
  Espressif, Silicon Labs and FTDI so those boards stay selectable without the retry. The WebUSB wrapper turns a cancelled or empty
  chooser into a message about data cable, OTG adapter / OTG setting and other apps holding the board.
* **Header.** The header buttons are laid out by `editor/header-bar.ts` (task 212: free gaps around PXT's toggle, "Device" menu on small
  screens); this task only keeps its 40 px touch targets for the editor's own dialogs on touch screens (`installTouchStyles`).

## D10 Device list and upload to several boards (task 224)

* **Identity = factory MAC.** A board is one list entry whatever transport sees it: 12 lower case hex digits of `machine.unique_id()`.
  WiFi presence and radio beacons already carried it; Bluetooth reports it as a fourth string of the HELLO reply (older runtimes:
  a separate `ble:<name>` row until a connection shows the id; NO matching by the default name, the Bluetooth name comes from the
  Bluetooth MAC = base MAC + 2); USB reads it when the raw REPL is entered. Ports and Bluetooth handles are never trusted: the id
  read from the connected board is compared with the target before anything is written (`devices/identity.ts`).
* **Registry** in `localStorage` `espblocks.devices.v1` (`editor/devices/device-store.ts`): name, alias, board type, runtime version,
  last seen, per-transport state, selection. No PIN, access code, key or broker password is ever stored there; those stay in their own stores.
* **Rename is a local alias** (this browser only); the board keeps its own name.
* **Listing is automatic:** every board of the user's channel and access code appears (foreign boards never pass the authentication).
* **Transport order** for uploads: WiFi, radio, Bluetooth, USB; the user can pin one per device. A single Download never falls back silently;
  the multi-upload tries the next transport once.
* **Concurrency** (`TRANSPORT_LIMITS`): WiFi up to 4 uploads at once; radio, Bluetooth and USB one after the other (one stick; the browser
  asks for each Bluetooth device / USB port). Lanes of different transports run at the same time. A failure is isolated per device.
* **An outdated runtime is a hint, not an error:** the uploader updates it with the next upload.
* **Multi-upload control (review round 1):** an attempt is cancelled at its time limit or on Abort, its connection is closed and awaited
  before another attempt to that board may start (a board whose attempt cannot be stopped is left alone); the automatic retry never
  uses a transport that needs a browser chooser. The wireless service thread has a 16 KB stack; when that cannot be allocated, only
  Bluetooth / radio fall back to the 8 KB default (WiFi upload is known to need more), otherwise a clear reason is reported.
