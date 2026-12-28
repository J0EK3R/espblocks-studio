# Hardware test suite (work in progress, task 216)

Automated tests of ESPBlocks Studio against a REAL board (Fox:bit, CH340). It is NOT part of `npm test`: it needs a board,
a machine it is plugged into (a Raspberry Pi in the first setup) and takes many minutes.

## What it does
* `editor.py` drives the real built editor (`built/packaged`, served on `localhost`) in Chromium with Playwright. Web Serial is
  the browser's own: a managed browser policy (`SerialAllowUsbDevicesForUrls`, one JSON file, see below) lets exactly the
  board's USB serial chip be opened from the editor's origin without a chooser. Web Bluetooth: planned (Chromium flag + CDP
  `DeviceAccess` for the chooser), not done yet.
* `cases/c*.py` are the cases (`suite.case(id, title, group)`); `board/*.py` are MicroPython scripts run on the board through mpremote.
* `run_suite.py` saves the user's files (ble.json, program.py, main.py, boot.py) before the first case and restores them after the last one.
* Results: `results.jsonl` (one line per check), logs and camera shots in the output folder.

## Configuration (environment variables, no private values in this repository)
See `config.py`: `ESPB_HW_DIR`, `ESPB_HW_PORT`, `ESPB_HW_USB_VID/PID`, `ESPB_HW_BOARD`, `ESPB_HW_CAMERA_URL`, `ESPB_HW_SITE`, `ESPB_HW_WIFI_CONF`
(ssid= / password= file that stays on the test machine; never logged: `hwlib.scrub`), `ESPB_HW_MQTT_HOST`, `ESPB_HW_SOAK_MINUTES`.
`run.sh` ships the suite to the test machine (`ESPB_HW_SSH`, a command that runs a shell line there; unset = run locally) and copies the results back to `ESPB_HW_RESULTS`.

## Setup of the test machine
Folder `$ESPB_HW_DIR` with `venv/` (mpremote, esptool, bleak, pyserial) and `$HOME/.pwvenv` (Playwright + pyserial, `playwright install chromium`).
Browser policy (needs root, remove it afterwards): `/etc/opt/chrome_for_testing/policies/managed/espblocks-bench.json`
`{"SerialAllowUsbDevicesForUrls":[{"devices":[{"vendor_id":6790,"product_id":29987}],"urls":["http://localhost:8123"]}]}`

## Run
`SHIP_SITE=1 test/hardware/run.sh <group or case prefix>...` (groups: basics, usb, flash, sensors; `list` prints all). Build first (`npm run build`).
