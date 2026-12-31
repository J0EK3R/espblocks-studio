# Wireless upload over Bluetooth (iot:bit, Matrix-bit, Fox:bit)

The **Download** button can send the program to the board over Bluetooth LE instead of the USB cable. Firmware flashing
stays USB-only, and Bluetooth upload is switched on over USB once. The protocol is in `docs/ble-protocol.md`.

## Requirements

* iot:bit, Matrix-bit or Fox:bit with the standard ESP32 MicroPython firmware (the Web-bit V2 has an ESP32-S2 without Bluetooth).
* Chrome or Edge (desktop or Android) on an `https://` page or `localhost`. Windows 11, macOS and Android work out of the box; on
  Linux open `chrome://flags/#enable-web-bluetooth`, enable it and restart the browser. Firefox, Safari and every browser
  on iPhone / iPad have no Web Bluetooth: they keep the USB / ZIP paths. The editor names the real cause when Bluetooth is
  missing (insecure page, unsupported browser, Linux flag).

## Set up (once per board)

1. Connect the USB cable, press **Bluetooth** (header) and **Enable over USB (new PIN)**. The editor installs the runtime
   (it contains the Bluetooth code), makes sure the board boots it, writes `/ble.json` and restarts the board. The same
   switch is a checkbox in the flasher dialog (default on for these boards).
2. Write down the 6 digit PIN. It is also saved in this browser; a second browser asks for it.
3. The board now advertises as `ESPBlocks-XXXX` (last two bytes of its Bluetooth address).

## Download over Bluetooth

* Once set up, **Download** asks "USB cable" or "Bluetooth" (tick *Remember* to stop asking; the Bluetooth dialog changes
  it again). Without any setup Download behaves exactly as before. While a USB console is connected Download keeps using USB.
* The browser shows its device chooser (first time), the editor signs in with the PIN, stops the program, sends the runtime
  only if it changed, sends the program, and the board restarts (hard reset). The console reconnects by itself and shows the
  program output; **Stop** and **Reset** work over Bluetooth, too.
* A full runtime upload takes about a minute at the default 20 byte MTU and much less when Chrome negotiates a larger MTU
  (measure it: `docs/hardware-test.md`). Later uploads only send the program.
* Hold button **B** while resetting (safe mode): the program is not started, but Bluetooth upload still works, so a program
  that blocks the board can be replaced wirelessly.

## Security model

* **Opt-in.** Without `/ble.json` the radio stays off (the board is not even visible). It is only written over USB; the
  board refuses to read or write `/ble.json` over Bluetooth.
* **PIN with challenge-response.** The PIN is never sent. The board gives a fresh random nonce per connection, the editor
  answers with HMAC-SHA256 keyed by SHA-256(salt + PIN). Five wrong answers lock authentication for 60 seconds.
* **No encryption.** BLE pairing and bonding are not reliably usable from Web Bluetooth, so the link is not encrypted:
  someone in radio range who records a whole upload can read the uploaded program (do not put secrets, WiFi passwords or
  MQTT passwords in programs you send wirelessly). They cannot replay the login. A 6 digit PIN can be guessed in a day at
  the lockout rate, so switch Bluetooth upload off (Bluetooth dialog) on boards that stay in untrusted places.
* **Restricted writes.** Only `/main.py`, `/program.py` and `/lib/espbits/...` can be written; every file goes to `.part`
  first, is checked by size and SHA-256, then renamed; the runtime's `VERSION` file is written last.
* **Limits:** the PIN is stored in the browser's localStorage (readable by anyone with access to that profile) and as a
  hash plus salt on the board. Anyone with the USB cable can still do everything.

## Problems

| Message | What to do |
| --- | --- |
| No board was chosen or found | Bluetooth upload must be enabled (see above), board powered, no other tab or phone connected to it |
| Could not connect to the board | Move closer, close other tabs, press the board's reset button |
| Too many wrong PINs | Wait 60 seconds; or connect USB and enable again (new PIN) |
| Firefox / Safari / Linux hints | see Requirements |
| Upload failed ... connection was lost | The old program stays; just press Download again |
| Upload failed at the very end ("NetworkError") with an editor before 0.13.1 | The files were on the board and it restarted; update the editor (0.13.1 and later also finish an upload with an old board) |

BLE and WiFi share the ESP32 radio and about 40 KB of RAM; programs with many parallel tasks or MQTT may run out of
memory with Bluetooth on. Switch it off if the console shows `MemoryError` (see `OPEN-POINTS.md`).

## Measured on real boards (task 232, Raspberry Pi with Chromium and the Pi's Bluetooth adapter)

The ATT round trip of one write with response is about 100 ms (connection interval of the bench adapter), so the time is set by the
number of writes: a program upload with the runtime up to date takes about 13 s, a full runtime update (42 files) about 3 minutes.
See `tasks/232-espblocks-ble-upload-fix/dev-notes.md` for the evidence and the campaign (`test/hardware/ble_campaign.py`).
