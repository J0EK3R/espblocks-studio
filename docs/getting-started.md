# Getting started (iot:bit)

## What you need

* An iot:bit (ESP32) board and a USB **data** cable (charge-only cables do not work).
* A computer with **Chrome or Edge** (desktop), or an **Android tablet / phone with Chrome** (see "Android" below). Firefox and
  Safari have neither Web Serial nor WebUSB: there you can only build programs and download a ZIP, flashing and one-click upload are
  not available. iPhones and iPads cannot talk to USB devices from a browser at all.
* The **CH9102 USB driver** on Windows and macOS (the board's USB-serial chip, vendor id 0x1A86; Linux and ChromeOS
  need nothing). If the board does not show up as a port when you press *Connect*, install the driver from WCH and
  replug the board.

Close everything else that may use the serial port first (Arduino IDE, serial monitors, other ESPBlocks tabs): a port
can only be opened by one program.

To put a board in the **Devices** list without uploading anything, use **Add device** on the home page or in **Devices** (USB, Bluetooth, WiFi or Radio; see
`devices.md`, Adding a board).

## Android (tablet or phone)

Chrome on Android talks to the board over **WebUSB** (the page chooses it automatically; Chrome's Web Serial does not list wired
boards on most devices). Supported USB chips: CH340 (Fox:bit), CH9102 / CH343 (iot:bit, Matrix-bit) and the native USB of the
ESP32-S2 (Web-bit V2). Not supported: CP210x and FTDI boards.

1. Connect the board with a USB **data** cable and, if the tablet has only USB-C, a USB-C to USB-A (or micro-USB) **OTG adapter**.
   Some tablets have an "OTG" switch in the settings; turn it on. Powering a hungry board from a tablet can fail: use a powered hub.
2. Press **Download** or **Flash firmware**. Chrome shows its own device list: choose the board (CH340 / "USB Serial"). Android then asks
   once for permission to use the device: tick "always" and confirm. If the list is empty: other cable (data!), OTG adapter, replug,
   and close other apps that use USB serial (serial monitors, Arduino apps).
3. Flashing defaults to 230400 baud on Android (the backup takes twice as long); raise it to 460800 when it works.
4. Use Chrome (not an in-app browser or Firefox); update Chrome to a current version. Chrome on tablets of about 10 inch and larger
   often shows the *desktop site* (its user agent then says Linux, not Android): the page recognises this by the touch screen
   (coarse primary pointer) and still uses WebUSB. The flasher dialog shows the method in use ("USB method: WebUSB" / "Web Serial").
5. **If the device list is empty, the board cannot be opened or nothing happens:** the message (any failure to choose or open the port) offers the button **Try the other USB method** (also in the flasher
   dialog after a failed attempt; there the line "USB method: ... (tap to change)" is always tappable). It switches between WebUSB and Web Serial and remembers the choice in this browser; then press
   Download / Connect and flash again. The same can be set in the page address: `?usb=webusb`, `?usb=serial`, `?usb=auto` (forget the choice).
6. Wireless upload (Bluetooth, radio, WiFi) is set up over the same USB connection once and works without cable afterwards. The
   radio stick also works on Android (USB OTG).

## 1. First flash (once per board)

1. Open https://j0ek3r.github.io/espblocks-studio/ and create a project.
2. Pick your board with the **Board** button in the header (iot:bit is the default), then click **Flash firmware** (header). On a small screen (tablet, phone) these buttons are in the **Device** menu in the header, left of the Blocks / JavaScript switch; the version of the studio is shown at the right of the header (tap it for commit and build date). The dialog installs MicroPython (`ESP32_GENERIC` for an ESP32, `ESP32_GENERIC_S2` for an ESP32-S2 such as the Web-bit V2, chosen by the detected chip; the version is shown in the
   dialog; it is hosted by the page itself and its SHA-256 is checked before anything is written).
3. Optional: tick **Back up the current flash first**. The iot:bit has 8 MB of flash; the backup takes about 3 to 6
   minutes at 460800 baud and is saved as a `.bin` file you can restore with `esptool write_flash 0 <file>`.
4. Press **Connect and flash**, choose the port (usually "CH9102" / "USB-Enhanced-SERIAL") and wait: connect, erase,
   write, verify (MD5 of the written data), hard reset. **Everything on the board is erased**, including files from an
   earlier MicroPython installation.
5. Press **Install runtime now**: the ESPBlocks runtime (the Python library the blocks need) and a small hello program
   are uploaded. The OLED shows "Hello" (on the Web-bit V2 and the Fox:bit "Hello" scrolls over the LED matrix).
   Fox:bit: the board has a CH340 USB serial chip (the port is usually called "USB-SERIAL CH340") and 4 MB of flash (the standard image fits as it is;
   if automatic reset into the bootloader fails, hold button A while you press RESET, then press **Connect and flash**).

**MicroPython is already on the board?** Then skip the flash (it erases everything): press **Add device > USB cable**; a board without
the runtime offers **Install runtime**, which writes only the runtime and keeps your files. The flasher dialog has the same as
**Install runtime only (no flash)**.

You can use your own firmware instead: choose a `.bin` file (written at 0x1000, the ESP32 layout); it is only checked
for a plausible size and the ESP image header, not against a hash.

If flashing fails: lower the speed (115200 or 230400), try another cable or USB port, or hold the BOOT button on the
board while pressing *Connect and flash*. A board with another chip (ESP32-S3, C3 ...) is refused.

## 2. First program

1. Build a program, e.g. `show string "Hi"` in *on start*, or open the JavaScript / Python tab.
2. Press **Download**. The first time the runtime is uploaded (a few seconds); later uploads skip it as long as the
   runtime did not change. The console panel shows the board output; **Stop**, **Reset** and **Disconnect** are there too.
3. Hold button **B** while pressing reset to start the board in safe mode (the program is not run) if a program blocks
   the board.

### Rename and delete projects

Every project card on the home page (**My Projects**) has a pencil and a trash button. The **pencil** opens a small dialog to
rename the project (Enter saves, Escape cancels; the name is trimmed and cannot be empty; several projects may share a name). The
**trash** asks for confirmation (it names the project and its last change; **Cancel** is selected first) and then deletes the project for good: this cannot be
undone. Tapping the rest of the card opens the project as before. Both actions briefly open the project in the background
and return to the home page; renaming counts as a change, so the project moves to "just now". On a phone the project cards are shown one below the other.

## 3. Wireless upload over Bluetooth (optional, iot:bit / Matrix-bit)

Chrome or Edge only (Linux: enable `chrome://flags/#enable-web-bluetooth`). Not available on the Web-bit V2.

1. With the USB cable connected press the **Bluetooth** button (header) and *Enable over USB (new PIN)*, or keep the
   checkbox "Enable Bluetooth upload" ticked when you press *Install runtime now* in the flasher dialog. Write down the 6 digit PIN.
2. Unplug the cable (power the board from USB power or a battery). The board advertises as `ESPBlocks-XXXX`.
3. Press **Download**, choose *Bluetooth*, pick the board in the browser's chooser and enter the PIN (saved afterwards).
   The program is sent, the board restarts and the console shows its output.

The link is PIN protected but not encrypted: no secrets in wirelessly uploaded programs. Details, security model and
problem table: `docs/ble-upload.md`. Firmware flashing always needs the USB cable.

## 4. Wireless upload over ESP-NOW (optional, needs a second board as radio stick)

No cable per board and no router: one board stays plugged in as the **radio stick**, the editor uploads through it to every
board in range, encrypted with your access code. Set it up with the **Radio** button (access code, enable the targets and the
stick over USB), then **Download** -> *Radio (ESP-NOW)*. Details: `docs/espnow-upload.md`. The **Radio** blocks (`docs/radio.md`)
let boards talk to each other.

## 5. Wireless upload over WiFi and an MQTT broker (optional, all boards)

The board joins your WiFi and reaches an MQTT broker; the editor uploads through the same broker, encrypted with your access code.
Choose a broker (a public test broker is preselected; your own: `docs/broker-setup.md`), press **WiFi**, enter WiFi name and password
with the board on USB, then **Download** -> *WiFi (MQTT broker)*. Details: `docs/mqtt-upload.md`.

Projects can be kept in a GitHub repository and opened on another device (**Repository** button): `docs/git-storage.md`.

See `docs/hardware-test.md` for the checklist of things that still need verification on real hardware.
