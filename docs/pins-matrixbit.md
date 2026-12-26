# Matrix-bit pin map and verification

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
| Accelerometer | MSA300 at 0x26 / 0x62 (mPython), QMI8658 at 0x6B / 0x6A | flat board (0, 0, 1000 mg), no gestures |
| Magnetometer | MMC5603 / MMC5983 (0x30) or QMC5883 (0x0D) | no block uses it, not probed |

Run the I2C scanner of the user's board (`docs/hardware-test.md`, item 35) and report the addresses: the candidate lists
`IMU_CANDIDATES` / `OLED_PROBE` in `matrixbit.py` are then reduced to the real chips. The register sequences of the MSA300 and QMI8658
drivers (`runtime/espbits/imu.py`) are written from memory of the datasheets.

## Differences to the iot:bit

None in the blocks: OLED, three RGB LEDs, six touch pads, light and sound sensors and the motion blocks are all available. The
board title in error messages is `Matrix-bit`.
