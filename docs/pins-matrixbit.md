# Matrix-bit pin map and verification

Board overview with chip, memory and speed score: [Matrix-bit](boards/matrixbit.md).

Source: the vendor edge-connector diagram (`ref/matrixbit_edge_pins.png`) and shop pictures. The diagram prints P numbers
only, **no GPIO numbers**. The Matrix-bit is built on the mPython ("Zhangkong") reference design (its flash dump was made with
the mPython board profile), so the runtime assumes **the same GPIO mapping as the iot:bit** (`docs/pins-iotbit.md`). Everything
here is **unverified** (`docs/hardware-test.md`, items 35-40).

Pin table: `runtime/espbits/boards/matrixbit.py`; simulator profile `sim/profiles.ts` (same as the iot:bit).

## What the diagram confirms

P4 = light, P5 = button A (BOOT0), P6 = buzzer, P7 = RGB pixels, P10 = sound, P11 = button B (BOOT2), P19 / P20 = I2C SCL / SDA,
P13-P16 = SPI, touch P23-P28 = P, Y, T, H, O, N, P0-P3 analog. P12 has no label (not connected). These are the iot:bit
assignments, which is why the GPIO numbers are taken over from there: LEDs GPIO17, buttons GPIO0 / GPIO2, buzzer GPIO16, light
GPIO39, sound GPIO36, I2C SDA 23 / SCL 22, touch 27 / 14 / 12 / 13 / 15 / 4.

## Devices with unknown chips (probed at run time)

| Device | Assumption | Behaviour when it does not answer |
| --- | --- | --- |
| OLED 0.96" 128x64 | SSD1306 at 0x3C, 0x3D tried second | one console line `no OLED answered`, drawing is ignored |
| Accelerometer | QMI8658 at 0x6B / 0x6A first (seen on the V2.00 photo), MSA300 at 0x26 / 0x62 as fallback for other revisions | flat board (0, 0, 1000 mg), no gestures |
| Magnetometer | marking 5983 on the photo = MMC5983MA (usually 0x30); QMC5883 (0x0D) is the other guess | no block uses it, not probed |

Run the I2C scanner of the user's board (`docs/hardware-test.md`, item 35) and report the addresses: the candidate lists
`IMU_CANDIDATES` / `OLED_PROBE` in `matrixbit.py` are then reduced to the real chips. The register sequences of the MSA300 and QMI8658
drivers (`runtime/espbits/imu.py`) are written from memory of the datasheets. With the QMI8658 seen on the photo the MSA300 entries
are only a fallback and can be removed once a scan confirms 0x6B / 0x6A.

## Chips seen on the photo of the V2.00 back

ESP32-D0WDQ6-V3 (no PSRAM chip visible), Winbond 25Q64JV flash (8 MB), IMU marked 8658 = QMI8658 (**not** an MSA300), magnetometer
marked 5983 = MMC5983MA, CH9102F USB bridge. The OLED controller is still unknown (front side not identified) and the GPIO map is
still the one of the reference design. Everything here is only seen on the photo.

## IMU axis mapping

The QMI8658 is mounted exactly like on the iot:bit (pin 1 dot top left on the back photo, edge connector at the left), so the same
mapping applies: `IMU_AXES = {"qmi8658": (1, 0, 2)}`, `IMU_SIGN = {"qmi8658": (-1, 1, -1)}` (`x = -rawY, y = +rawX, z = -rawZ`,
derivation in `docs/pins-iotbit.md`). The dict form restricts it to the QMI8658: an MSA300 found on another revision keeps its
raw axes because its mounting is unknown. Status: derived from the photo, not tested on the running board (item 37).

## Differences to the iot:bit

None in the blocks: OLED, three RGB LEDs, six touch pads, light and sound sensors and the motion blocks are all available. The
board title in error messages is `Matrix-bit`.
