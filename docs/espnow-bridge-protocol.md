# Radio stick: serial protocol (task 204)

A second ESP32 board (any board of this project, even the Web-bit V2) plugged into the PC over USB acts as the **radio stick**:
the browser has no ESP-NOW, so the editor talks to the stick over Web Serial and the stick talks to the target boards.
Implementation: `runtime/espbits/_bridge.py` (stick), `editor/espnow/serial-bridge.ts` (editor).

## Frame

`0xE5 0xB1 | len u16 LE | type u8 | payload | crc32 LE` where `len` = 1 + payload length and the CRC-32 covers `type + payload`.
A parser resynchronises on the next magic after garbage or a bad CRC.

## Requests (editor -> stick), reply type = request + 0x80

| type | name | payload | reply payload |
|---|---|---|---|
| 1 | HELLO | - | version string, own MAC (6), channel |
| 2 | SCAN | channels bitmask u16 LE, dwell ms u16 LE | `OK` after the scan (BEACON events arrive meanwhile) |
| 3 | OPEN | mac (6), channel | `OK` |
| 4 | TX | mac (6), data | `OK` or ERROR |
| 5 | CLOSE | mac (6) | `OK` |
| 6 | SETCHAN | channel | `OK` |
| 7 | EXIT | - | `OK`, then the stick leaves its role |

## Events (stick -> editor)

* `0xA0 RX`: mac (6), rssi i8, data - an ESP-NOW message from a board.
* `0xA1 BEACON`: mac (6), channel, rssi i8, beacon body - answer to a probe.
* `0xFF ERROR`: code, text - also the reply to a malformed request.

## Leaving the stick role

Boot runs the bridge instead of the user program when `/bridge.json` has `"enabled": true` (written over USB by the editor
dialog). Three consecutive `0x03` bytes outside a frame (what the editor's raw REPL entry sends) or `EXIT` end the role, so the
board can be programmed over USB again. Holding button B while resetting (safe mode) skips the stick.

The stick does not decrypt anything: it relays opaque secure channel messages (`docs/secure-channel.md`).
