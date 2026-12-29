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
`SHIP_SITE=1 test/hardware/run.sh <group or case prefix>...` (groups: basics, usb, flash, sensors, motors; `list` prints all). Build first (`npm run build`).

## Motor case (group `motors`, moves hardware)
Only runs when both `ESPB_HW_MOTOR` (M1..M4) and `ESPB_HW_SERVO` (S1..S8) are set, so a plain run never moves anything. Optional
`ESPB_HW_MOTOR_CAMERA_URL` (JPEG snapshot of the motor and servo): frames about once a second are saved to `shots/motors_nnn.jpg` and listed with
timestamps next to the step markers in `results.jsonl` (INFO, judged by a person; the camera lags 2-3 s). The sequence ends with all 16 PCA9685
channels written to (0, 0) over raw I2C, also after an error. Example:
`ESPB_HW_MOTOR=M1 ESPB_HW_SERVO=S1 ESPB_HW_MOTOR_CAMERA_URL=http://<camera>/snapshot.jpg test/hardware/run.sh motors`

## Bluetooth campaign (task 232)
`ble_campaign.py` (stages `uploads N`, `wrongpin`, `interrupt`, `status`) drives the real editor in Chromium with the browser's own Web Bluetooth
(chooser answered over CDP, `devices_bench.py blereal` is the single-shot variant) against a board that has Bluetooth upload on with a bench PIN.
After every upload it reads the board over USB (mpremote `resume`, never a soft reset) and compares program and runtime with the build. Needs the
site and `runtime-bundle.json` next to it (`ESPB_HW_SITE`), `ESPB_HW_BLEPIN`, and `ESPB_HW_BLENAME` when several boards are in range.
