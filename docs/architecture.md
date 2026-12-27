# Architecture and Phase 0 spike decisions

ESPBlocks Studio is an own PXT target (pxt-core 13.3.3). The block editor, JavaScript and Python editors and the
simulator run in the browser (static site, GitHub Pages). Programs are executed on the board by MicroPython.

```
Blocks / JavaScript --PXT ts2py--> Python --lint--> Web Serial raw REPL --> /program.py on the board
                                                                    runtime library /lib/espbits (uploaded once, VERSION hash)
```

* `libs/` block libraries (core, oled, led) + board packages `hw---<id>`
* `sim/` own iot:bit simulator (SVG art, OLED canvas), shims for the block APIs
* `runtime/espbits/` MicroPython runtime implementing the same API (`basic`, `input`, `music`, `oled`, `led`, ...)
* `editor/` editor extension: Download button -> Python -> lint -> Web Serial upload, console panel, ZIP fallback
* `test/conformance` runs the same program as Python (MicroPython, fakes) and as simulator JS; traces must be equal

## D1: Python generation - PXT ts2py (decided)

Spike S1 showed that PXT's own TypeScript-to-Python converter works in node and in the browser. Gaps are closed by
(a) a prelude `espbits.api` (type aliases `number/string/boolean`, JS compatible `str`, a `Math` class, enums),
(b) a lint step (`editor/webserial/lint.ts`) that rejects JS-only string/array methods (`char_at`, `substr`,
`index_of`, `remove_at`, ...) and the bitwise `|` before upload. No own emitter is needed.

## D2: Concurrency - `_thread` workers (decided, soak test open)

Spike S2: one `_thread` worker per `forever` loop (max 8, stack 8192), lazily started handler workers with a
one-slot event queue (handlers are non-reentrant), `bus_lock` for I2C/SPI, `init_lock` for lazy hardware init,
`pause()` raises `Stopped` to end workers, the main thread is the event pump (Ctrl-C stops everything).
Validated on the real MicroPython v1.29.0 unix port. A 30 minute soak on the ESP32 is in `docs/hardware-test.md`.
`asyncio` was rejected: blocking blocks (`play tone`, `show string`) would need `await` rewriting.

## D3: Board chooser - bundled `hw---<id>` packages

PXT selects hardware variants through bundled packages named `hw---<id>` plus `variants` in `pxtarget.json`; all three boards
(`iotbit`, `matrixbit`, `webbitv2`, `foxbit`) are visible. The new-project templates depend on `hw`; PXT replaces that name by
`hw---<pxt.hwVariant>` when the project loads (the stub package `libs/hw` only exists so the target build can resolve it).
`hw.ts` of each package calls `espboard.select("<id>")`, which selects the simulator profile (`sim/profiles.ts`: parts,
edge pin table, pin rules, art). The runtime side is `runtime/espbits/boards/<id>.py`, chosen by `use_board("<id>")` in the
program header; `pxt.hwVariant` also decides which header the upload writes.

The stock PXT dialog is not reachable from this target's menus and its default action starts a cloud compile, so the editor
adds a **Board: <name>** header button (`editor/board-button.ts`) that opens the dialog with `skipDownload`.
All custom header buttons belong to ONE bar (`editor/header-bar.ts`, see "Header bar" below). The choice is a
global browser setting (localStorage `espblocks.board`), not stored per project. Projects made before this change have no `hw`
dependency: their simulator stays on the iot:bit profile while the upload uses the chosen board.

Parts a board lacks: the runtime raises `ValueError("no OLED on the Web-bit V2")` (`_board.need`) and the simulator throws the
same text; the blocks stay visible in the toolbox (PXT cannot hide blocks per variant). Conformance programs with
`"board": ...` in their script run on both sides with that board and keep the pin tables in sync.

## Other decisions

* `isNative: false`: no C++ toolchain, no hex file.
* The runtime is bundled into the editor (`scripts/build-runtime-bundle.js`) and uploaded to `/lib/espbits` only
  when its hash changed; `/main.py` is a tiny launcher so that holding button B at boot gives a safe mode.
* `pxt staticpkg` output is post-processed (`scripts/postbuild-static.js`): telemetry removed, third-party artwork
  removed, own favicon. `test/e2e/audit.test.js` guards this.
* Wireless upload (task 203): `Uploader` works on a `FileStore` (`editor/upload/filestore.ts`); USB uses the raw REPL, Bluetooth uses
  `editor/ble/*` against `runtime/espbits/_ble.py` + `_bleproto.py`. See `docs/ble-upload.md`, `docs/ble-protocol.md` and decision D5. Transports are plugins of a framework (`_xport.py`, `editor/transport/`); ESP-NOW upload, the MQTT relay upload and the Radio blocks are described in `docs/espnow-upload.md`, `docs/mqtt-upload.md`, `docs/radio.md` and decision D6.

## Header bar and studio version

`editor/header-bar.ts` owns every custom control of the page header (Flash firmware, Board, Bluetooth, Radio, WiFi) and the
version label. Modules create their button as before (element ids unchanged) and hand it over with `addHeaderButton(button, visible)`;
`visible` decides whether the control is offered (the Board button only inside an open project). The bar never uses hard-coded
positions: it measures the free gaps of PXT's header (`#mainmenu`: logo, Blocks / JavaScript toggle, icons on the right) with
`getBoundingClientRect` and recomputes on resize, orientation change, DOM changes of the header and on a 500 ms timer.

* The buttons stay in a row in the gap right of the logo when they fit.
* Else one **Device** menu button holds them (touch friendly entries of at least 44 px, arrow keys, Escape, `aria-haspopup` /
  `aria-expanded`, `role=menu`); the menu also lists the version. Status marks that a module adds to its button move with the button into the menu.
* Else (about 60 px or less, e.g. phones) the menu button shows only the trigram icon; as a last resort it uses the widest gap.
* The version label `v<package.json version>` sits in another free gap (or beside the buttons); a click or tap opens a box with commit and
  build date, the tooltip shows the same.
* Two small PXT header fixes live in the same file: the settings icon was white on the white header, and a stray "0" text node sat next to the home icon.

The studio version comes from `package.json` (PXT shows it in Settings, About). `scripts/build-version.js` writes the git-ignored
`editor/version.generated.ts` (version, short commit, UTC build date; falls back to `$GITHUB_SHA` and "unknown" without git).
See `docs/versions.md` for when to raise it. `test/e2e/header.test.js` checks the layout for six window sizes.
