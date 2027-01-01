# Device list and upload to several boards (task 224)

The **Devices (n)** button in the header (visible on the home page too) opens the list of your boards as **cards** with the picture of
the board and its connections; the home page shows a **My devices** strip, and an open project shows the connections of its upload
target in the header (see "Transport badges"). Select one board as the target of **Download**, or select
several and send the same program to all of them in one step (a school class, a row of robots).

## Which boards appear

* **One entry per physical board**, however many ways lead to it. The key is the chip's factory MAC address: the same board seen over
  WiFi, over the radio stick, over Bluetooth and over the USB cable is one row with a badge per way (WiFi, Radio, Bluetooth, USB).
  Green = reachable now, grey = seen before but not reachable, outlined = state unknown (Bluetooth cannot be scanned by a browser).
* **Automatic:** every board on your channel with your access code appears (WiFi: while the panel is open and on **Refresh**; radio:
  on **Refresh**, the scan takes a few seconds). Boards of other access codes never appear. Boards you used over USB or Bluetooth
  appear after the first connection (the board reports its id, so the cable and the radio entry join into one row).
  Boards with a runtime from before 0.10.0 do not report their id over Bluetooth: they stay a separate row (named by their
  Bluetooth name) until one connection shows the id. They are NOT matched by name: the Bluetooth name is built from the
  Bluetooth MAC, which is not the base MAC the id is made of.
* Per board: name, board type, online / offline, last seen, runtime version, badges. A runtime that differs from the one of the
  editor shows a warning sign: **not an error**, the next upload updates the runtime.

## Adding a board

The **Add device** button of the Devices dialog (always there, also when the list is not empty) and the one in the **My devices**
strip of the home page (also there without any device, where the strip is just a title, one line and this button) open the same
chooser; it works on the home page without an open project. The button adds a board **without uploading a
program**. It offers four ways; ones the browser or the selected board cannot do are greyed out with the reason.

| Way | What happens |
|---|---|
| **USB cable** | Plug the board in first. The editor connects briefly, reads the id, the board type (from the program on the board) and the runtime version, records them and disconnects. A program that is running is **stopped** (the raw REPL interrupts it, as Download does; the editor cannot tell beforehand): press **Restart** to run it again. A board that is already open in the editor's console stays open. |
| **Bluetooth** | The browser's list shows the boards named `ESPBlocks-...`; choose yours. The editor reads the board's greeting (id, type, runtime), records it and disconnects. No PIN is asked: it is asked at the first upload. |
| **WiFi** | Not set up yet: opens the WiFi dialog. Otherwise it scans your channel and adds every board it finds (a board needs about a minute after its restart to show up). |
| **Radio** | Not set up yet: opens the Radio dialog. Otherwise it scans with the USB radio stick and adds every board with your access code. |

* A board that is already in the list is **updated** (one row, name / selection kept). If its type differs from the board type
  selected in the editor, a note says so: switch the board type before uploading.
* A board that already runs **MicroPython but has no runtime** (or another runtime than this studio's) is added over USB; the
  result offers the green **Install runtime** (**Install this studio's runtime** when the board has a different one; the runtime
  version is a hash, so the studio can tell "different" but not "older" or "newer": if the page came from the browser cache, reload it
  first, a newer studio may be available). It reopens the same port (Android: the
  browser asks for the board again only when it no longer knows it), checks the board's own id (a board that cannot tell its id is refused, nothing is written) and then writes **only** the
  runtime (`/lib/espbits`), the launcher `/main.py` and an empty `/program.py` when there is none. It **restarts the board** so the
  runtime starts, closes the port and shows the runtime version in the list. **Nothing is erased and no program is uploaded: your
  files stay.** A `/main.py` of your own (neither the launcher of this editor nor empty) is first **copied to `/main_backup.py`**
  (`/main_backup2.py`, ... when there is one already; never overwritten), the copy is verified, and the success message names it; when
  the copy fails, nothing is written. The dialog is locked while it runs (about 20 seconds, keep the cable plugged in). It works from
  the home page without an open project. Afterwards open a project and press **Download**; Bluetooth upload is not switched on by this
  (use Bluetooth setup). **Flash firmware instead** stays available as the second choice.
* **When it fails** (cable pulled, another board): before anything was written the message says "Nothing on the board was changed". After
  the first write it says the install was interrupted, the runtime on the board is incomplete and your own files are kept. When all
  files are on the board and only the restart fails, it says the runtime is installed and to press **Reset** on the board (the list
  already shows the runtime). The
  runtime version file is written **last**, so an interrupted install never looks current: the button is offered again (also by the
  next Add device) and finishes the job.
* The normal **Download** is different: it always writes the launcher as `/main.py` and replaces a `/main.py` of your own **without**
  a backup.
* A board **without MicroPython** (blank flash, another firmware) does not answer: it is not added and the only way is **Flash
  firmware** (the flasher dialog). The same install without the add step: flasher dialog > **Install runtime only (no flash)**.
* A runtime from before 0.10.0 does not report its id over Bluetooth: it is added under its Bluetooth name and shows its id after the
  next update or USB connection. Bluetooth and WiFi / Radio cannot see a board that has no runtime at all.
* Cancelling the browser's list does nothing ("Nothing chosen.").
* **Android Chrome:** USB uses WebUSB (Chrome's own device list; the board must be plugged in, with an OTG cable, BEFORE you tap);
  Bluetooth needs Location switched on. Only one connection at a time: close the console or wait for a running upload.

## Transport badges

Every card, the home strip and the project chip show one badge per connection. The state is told by a symbol and the outline as well
as the colour (and by the tooltip), so it also works in the high contrast theme.

| Badge look | State | Meaning |
|---|---|---|
| `● WiFi` (filled, dot) | reachable | set up and the board answers now |
| `✓ BLE` (filled grey, check) | set up | the next upload over this way needs no new setup, the board is not known to be reachable (Bluetooth cannot be scanned by a browser) |
| `+ Radio` (dashed, plus) | not set up | click opens the setup (USB: plug the board in and press **Add device > USB cable**, or Download once) |
| no badge | not possible | the board cannot do it, e.g. no Bluetooth on the Web-bit V2 |

"Set up" means: **USB** the board was identified over the cable once; **BLE** the board is known and its PIN is stored in this browser;
**Radio** the board was heard and the access code is stored; **WiFi** the board was seen over the broker with the current settings (the
editor cannot read the WiFi password from the board); **MQTT** is the broker of this editor (settings stored; reachable while a board
answered): it is the same for all boards. A click on a set-up badge pins that way as the one used first for uploads (outlined; click
again for automatic).

* **Cards / List view** switches the dialog (remembered in this browser). A board of unknown type shows a neutral picture.
* **Project header:** a chip with the board picture, the name and the badges of the selected target (`No device selected` / `<n> devices`
  otherwise; narrow screens show the count of usable ways). Click: a popover with the details, **Open Devices** and **Clear target**.

## Actions

| Action | What it does |
|---|---|
| checkbox | selects the board as upload target |
| Rename | a name for this list, stored in this browser only; the board keeps its own name |
| Console | opens the console of the board over its best way (WiFi, radio, Bluetooth, USB) |
| Restart | restarts the board |
| Remove | takes it off the list (after a question); it comes back when it is seen again |
| transport menu | `auto` (WiFi, radio, Bluetooth, USB in this order) or one fixed way for uploads |
| Refresh / Select all online | scan now / tick every board that is online |

## Upload target

* **One board selected:** the header shows `Target: <name> (WiFi)`. **Download** goes straight there, no question which board or
  transport. Click the chip to clear it. The selection survives a reload. Another board type than the editor's asks first.
* **Nothing selected:** Download behaves as before (USB, or the connection chosen in the Bluetooth / Radio / WiFi dialogs).
* **Several selected:** the header shows `3 devices`; **Download** or **Upload to selected** opens a dialog with one row per board:
  `queued`, `connecting`, `uploading`, `restarting`, `done`, `failed` (with the reason) or `cancelled`, and a log per board. **One failing board never
  stops the others**; **Retry failed** repeats only those. A board that failed over its best way gets one more try over its next
  way, but only over a way that needs no browser chooser (WiFi, radio), and only after the first attempt was stopped for good.
  **Abort** stops the whole run (connections are closed, queued boards are cancelled); while a run is active the dialog has no
  Close button. A board waiting for your click in the Bluetooth / USB chooser has a **Skip** button. "done" means the files and the
  runtime version were written and checked; it does not prove that the program runs.
* A selection is kept between sessions. When **Download** meets a kept selection of several boards it names them and asks; the
  panel's **Upload to selected** needs no second question. **Restart** asks first, too.

## The right board (USB and Bluetooth)

WiFi and radio links are bound to the board's id by the secure channel. A USB cable or a Bluetooth device handle is not: a USB
port is only known as "vendor / product id and position among equal ports", which shifts when another cable is unplugged, and two
boards can share a Bluetooth name. So before anything is written, restarted or opened as a console on a board chosen from the
list, the id read from the connected board is compared with the list entry. A different board stops the action with a message
naming both boards ("nothing was written"). A board that cannot tell its id (old runtime, empty board) is only used after you
confirmed. A plugged-in USB port never shows a board as online by itself (state "unknown" until a connection read its id).

## How many at once

| Way | At the same time |
|---|---|
| WiFi (MQTT) | up to 4 boards |
| Radio stick | 1 (one stick, one link) |
| Bluetooth | 1: the browser asks for each board, press the button in the row, then choose it |
| USB | 1: the browser asks for each port |

Different ways run side by side (WiFi boards upload while the radio boards queue on the stick). Every board has a time limit of 5 minutes.

## What is stored

Name, alias, board type, runtime version, last seen, per way a state and the channel / port key. **No PIN, access code, key, WiFi or broker
password.** The public test broker stays the default; names and runtime versions of your boards are visible on it to anyone who knows
your channel id (see `docs/mqtt-upload.md`). Clearing the browser data empties the list; it fills again on the next Refresh.

## Hardware findings (bench, 2026-12-29)

First real WiFi / MQTT run on Fox:bit, iot:bit and Web:Bit V2 (public HiveMQ broker, `wss` in the browser, TCP 1883 on the boards):

* `machine.unique_id()` equals the station MAC on all three boards, so the id seen over WiFi (MQTT topic), over the radio (beacon) and
  over Bluetooth (HELLO) is the same.
* The first upload failed ("Timeout while greeting the board") because the service thread overflowed its 8 KB stack
  (`maximum recursion depth exceeded`, never seen in the simulators). The thread now has 16 KB (`SERVICE_STACK` in `_xport.py`).
* Upload to all three boards at the same time over WiFi: about 20 s including the runtime update of a board that had an older one.
* **Fox:bit with Bluetooth upload switched on cannot start WiFi** (ESP32 without PSRAM: the WiFi driver finds no memory,
  `Expected to init 10 rx buffer, actual is 0`, the WiFi service then switches itself off). Use WiFi or Bluetooth on such a board.
* A board needs about 40 to 60 s after a restart to appear online again. A restart that is faster than the broker's last-will
  (about 45 s) never shows as offline.
