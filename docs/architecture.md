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

## D3: Board chooser - bundled `hw---<id>` packages (decided, dialog not e2e-tested)

PXT selects hardware variants through bundled packages named `hw---<id>` plus `variants` in `pxtarget.json`.
`hw---iotbit` is visible, `hw---matrixbit` and `hw---webbitv2` are hidden stubs (`experimentalHw`) until their
pin tables exist. The default variant is `iotbit`. The PXT chooser dialog is only triggered by PXT's own
`compile()`, which the Web Serial download flow bypasses (`onDownloadButtonClick`).

## Other decisions

* `isNative: false`: no C++ toolchain, no hex file.
* The runtime is bundled into the editor (`scripts/build-runtime-bundle.js`) and uploaded to `/lib/espbits` only
  when its hash changed; `/main.py` is a tiny launcher so that holding button B at boot gives a safe mode.
* `pxt staticpkg` output is post-processed (`scripts/postbuild-static.js`): telemetry removed, third-party artwork
  removed, own favicon. `test/e2e/audit.test.js` guards this.
