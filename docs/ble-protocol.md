# ESPBlocks BLE upload protocol (version 1)

Contract between `runtime/espbits/_bleproto.py` (board) and `editor/ble/protocol.ts` (editor). Both sides are tested
against each other (`test/webserial/ble.test.js` runs the real Python session behind a fake Web Bluetooth device).

## GATT

| Item | UUID | Properties |
| --- | --- | --- |
| Service | `e5b10000-5b1e-4b6b-9a52-6573706c6f61` | |
| RX characteristic (host -> board) | `e5b10001-5b1e-4b6b-9a52-6573706c6f61` | write (with response) |
| TX characteristic (board -> host) | `e5b10002-5b1e-4b6b-9a52-6573706c6f61` | notify |

The board advertises the name `ESPBlocks-XXXX` (XXXX = last two bytes of the Bluetooth MAC, upper case hex) in the
advertising data and the service UUID in the scan response. The RX buffer of the board is 512 bytes in append mode, so
writes that arrive before the handler ran are concatenated, not lost.

## Wire format

A stream of frames in both directions. A frame is `u16 length` (little endian, counts the type byte and the payload)
followed by `type` and `payload`. A frame may be split over several writes / notifications and several frames may share
one; both sides re-assemble. All numbers are little endian. A length above 600 is a framing error: the receiver
answers `E_BAD` and drops its buffer.

Host writes are at most `maxFrame` bytes (= ATT MTU - 3, reported in the HELLO reply, 20 before an MTU exchange);
`DATA` frames carry at most `min(maxFrame, 192) - 11` file bytes. The board splits notifications into MTU sized pieces.

## Commands (host -> board) and replies (board -> host)

| Command | Payload | Reply | Needs auth |
| --- | --- | --- | --- |
| `0x01 HELLO` | - | `0x81` proto u8 (=1), maxFrame u16, nonce 16 bytes, authRequired u8, freeMem u32, then four strings (u8 length + UTF-8): runtime version, board table name, salt, factory id (12 hex digits of the chip's MAC, task 224; a runtime without the field ends after the salt, the editor then reads an empty id) | no |
| `0x02 AUTH` | HMAC-SHA256(key = pinKey, message = nonce), 32 bytes | `0x82` status u8 (1 ok, 0 wrong), attemptsLeft u8 | no |
| `0x10 BEGIN` | - | `0x90`; stops the running program | yes |
| `0x11 MKDIR` | path | `0x91`; creates the directory and its parents | yes |
| `0x12 FILE_BEGIN` | size u32, sha256 32 bytes, path | `0x92`; opens `<path>.part` | yes |
| `0x13 DATA` | offset u32, crc32 u32, bytes | `0x93` nextOffset u32 (every 8th frame and after every empty frame) | yes |
| `0x14 FILE_END` | - | `0x94`; size and SHA-256 are checked, `.part` is renamed to the final path | yes |
| `0x15 READ` | path | `0x95` up to 256 bytes of the file | yes |
| `0x16 STAT` | path | `0x96` exists u8, size u32, sha256 32 bytes (zeros when missing) | yes |
| `0x20 FINISH` | - | `0xA0`; the board resets about 300 ms later (see Restart) | yes |
| `0x21 STOP` | - | `0xA1`; asks the program to stop (Ctrl-C) | yes |
| `0x30 PING` | - | `0xB0` | no |

Board-initiated: `0xC0 CONSOLE` (program output bytes, only after authentication) and `0xFF ERROR` = code u8 + extra.

`DATA` with an empty byte string and `offset == size so far` is the "sync frame": it is always answered with `0x93`,
which tells the sender that everything before it was accepted.

## Errors (`0xFF`, code u8, extra)

| Code | Name | Meaning |
| --- | --- | --- |
| 1 | `E_AUTH` | not authenticated |
| 2 | `E_LOCKED` | too many wrong PINs; extra = seconds left u16 |
| 3 | `E_BAD` | unknown command, short payload or framing error |
| 4 | `E_PATH` | path not allowed |
| 5 | `E_OFFSET` | `DATA` offset is not the expected one; extra = expected offset u32. Later frames are dropped silently until the expected offset arrives again |
| 6 | `E_CRC` | CRC-32 of the `DATA` bytes is wrong; extra = expected offset u32 (same resync rule) |
| 7 | `E_SHA` | SHA-256 or size of the finished file is wrong; the `.part` file is deleted |
| 8 | `E_NOENT` | file does not exist |
| 9 | `E_IO` | file system error |
| 10 | `E_STATE` | command not allowed now (e.g. `DATA` without `FILE_BEGIN`) |

## Authentication

* The editor generates `salt` (16 random bytes as hex) and a 6 digit PIN. `pinKey = SHA-256(utf8(salt) + utf8(pin))`.
  The board stores `pinKey` as hex plus the salt in `/ble.json` (written over USB only). The PIN itself is never stored on the board.
* The board answers `HELLO` with a fresh random nonce and the salt; the editor answers with `HMAC-SHA256(pinKey, nonce)`.
  A captured answer is useless on the next connection (new nonce).
* 5 wrong answers in a row lock authentication for 60 seconds (the counter survives disconnects, not a reset).
* The link is not encrypted: BLE pairing is not usable from Web Bluetooth. An attacker in radio range who records a full
  session can read the uploaded program (not secret) but cannot reuse the authentication.

## Allowed paths

Absolute, no `..`, no empty parts, at most 120 characters, no names ending in `.part`. Writable: `/main.py`, `/program.py`
and everything below `/lib/espbits/`. `/ble.json` can never be written or read over BLE.

## Safety of an interrupted upload

Every file is written to `<path>.part` and renamed after the size and SHA-256 check; the `VERSION` file of the runtime
is written last. A disconnect (or 30 s without a frame during a transfer, checked on the next frame) deletes the open
`.part` file. A cut link therefore leaves the old consistent state, and the next upload simply repeats.

## Restart (FINISH) and the ATT write response

On the ESP32 the Bluetooth stack calls the GATT write handler of the board synchronously and sends the ATT **write response only
after the handler returned** (measured on a Fox:bit, task 232: a handler that sleeps 500 ms makes the write take 585 ms). The
reply of a command is notified from inside the handler, the write response comes after it.

* Runtime 0.13.1 and later: `FINISH` only *schedules* the reset (`_xport.request_reset`); the service thread resets the chip
  300 ms later, outside the handler. The write is answered at once and the reply `0xA0` follows. Transports without a service
  thread (unit tests) keep the blocking reset.
* Older runtimes slept 300 ms and reset inside the handler. The reply `0xA0` was notified, but the link died before the write was
  answered, so a browser rejected the write of `FINISH` (Web Bluetooth `NetworkError: GATT Server is disconnected`) although the
  upload was complete. Editor 0.13.1 treats that as success when the `0xA0` reply arrived (`LinkFileStore.finish`), so an old board
  can still be updated over Bluetooth; the runtime update itself brings the fix. Without a reply the error stands.
* Consequence for other handlers: everything a handler does delays the write response of that very write. That is the pacing of
  the upload (one write with response per connection interval, about 100 ms on the bench adapter), not a fault.
* A requested reset is always carried out: when the service thread ends within the 300 ms (Stop over USB, the console park is interrupted,
  the last transport is switched off) the thread or whoever stops it resets the board at once (`honour_reset`, waits at most 300 ms). A
  second `FINISH` does not postpone it and gets the same reply `0xA0`; until the board has reset every other write command is answered
  with `E_STATE`, so no half-written `.part` file can appear.
* Editor: a rejected `gatt.connect()` (`NetworkError`, before any byte was sent) is repeated once after a disconnect and about 500 ms
  (not the "connecting" timeout, not the reconnect after the restart, not after the user cancelled).
