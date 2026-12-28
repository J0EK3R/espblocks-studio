# foxbit.py - pin map and device table of the Keyestudio Fox:bit (FB0001, ESP32-WROOM-32E module marked MGN4, 4 MB flash assumed).
#
# Source: docs/pins-foxbit.md (vendor manual, vendor pin diagram, MicroBlocks firmware facts). Photos of the board confirm
# the module, the IMU address and the axis silkscreen; nothing here is verified by running code on the board. Every value that only the board can confirm is marked UNVERIFIED and is
# listed in docs/hardware-test.md (section "Fox:bit", items F1..F20): the hardware test changes constants
# of this file, not logic.

NAME = "foxbit"
TITLE = "Fox:bit"

# ---- capabilities ----
HAS_OLED = False
HAS_SOUND = True          # on-board microphone on GPIO35
TRANSPORTS = ("ble", "espnow", "mqtt")   # wireless upload transports the hardware can run (classic ESP32: Bluetooth LE and WiFi)
HAS_BLE = "ble" in TRANSPORTS   # kept for the Bluetooth code and docs
MATRIX = (7, 5)           # columns, rows with the edge connector pointing down; logical index = y * 7 + x
OLED_PROBE = ()

# I2C bus on the edge connector (P20 = SDA = GPIO21, P19 = SCL = GPIO22)
I2C_ID = 0
I2C_SDA = 21
I2C_SCL = 22
I2C_FREQ = 400000

# No OLED: the placeholders keep the table complete, the blocks raise errors first
OLED_ADDR = 0x3C
OLED_WIDTH = 128
OLED_HEIGHT = 64
OLED_CONTROLLER = "ssd1306"

# QMI8658C accelerometer (chip marking 8658). The photo of the back shows a 0 ohm link fitted at 0X6B and the 0X6A pads empty, so
# the address is 0x6B (F3 confirms it by an I2C scan). 0x6A stays as fallback for other board revisions; a board where neither
# answers behaves like a flat board (FLAT = (0, 0, 1000) in imu.py).
IMU_CANDIDATES = (("qmi8658", 0x6B), ("qmi8658", 0x6A))
# Sign of the x / y / z axes (+1 or -1). The silkscreen axis cross on the back has X towards the G end of the edge connector
# (right with the front up and the edge connector down), Y towards the edge connector (down) and Z out of the back. An
# accelerometer at rest reads + on the axis that points up, so raw values are flat front up z = -1000, upright (edge down)
# y = -1000, tilted right x < 0, while our convention (micro:bit like) wants z = +1000, y > 0 for "logo up" and x > 0 for
# "tilt right". All three axes are therefore negated, which matches the MicroBlocks firmware. Derived, final check F8.
IMU_SIGN = (-1, -1, -1)

# 35 WS2812-2020 on GPIO13 (= edge pin P3). Brightness starts low, like on the Web-bit V2.
LED_PIN = 13
LED_COUNT = 35
LED_BRIGHTNESS = 40
# Upper limit of the sum of all colour channel values of all pixels (after brightness); larger images are scaled
# down. The vendor names 1000 mA for 35 x 3 x 255 = 26775 channel units, i.e. about 0.037 mA per unit; 6000 units are
# about 225 mA for the LEDs and leave headroom for a 500 mA USB port. UNVERIFIED estimate: measure with a USB meter (F6).
LED_MAX_SUM = 6000

# Physical order of the 35 pixels on the data line. The logical index (trace, blocks, simulator) is always
# y * 7 + x; only led._show() applies this mapping (see _board.matrix_perm). UNVERIFIED, decide with F4:
#   "rows"       pixel 0 top left, 6 top right, 7 below 0, 34 bottom right (MicroBlocks firmware order, the default)
#   "rows-snake" like "rows" but every odd row runs right to left
#   "cols"       column by column (5 per column)
#   "cols-snake" 5 per column, odd columns bottom to top: the vendor Arduino example (5 per row, 7 rows, odd rows
#                reversed) is this order, usually together with MATRIX_FLIP_X / MATRIX_FLIP_Y
MATRIX_ORDER = "rows"
MATRIX_FLIP_X = False     # mirror the columns (x -> 6 - x) before the order is applied
MATRIX_FLIP_Y = False     # mirror the rows (y -> 4 - y) before the order is applied

# Buttons (active low, internal pull-up). B is GPIO4 and no strapping pin (unlike the iot:bit).
BUTTON_A = 0
BUTTON_B = 4

# Passive buzzer on GPIO33 (not on the edge connector), driven by PWM
BUZZER_PIN = 33

# Analog sensors on ADC1 (input only, not on the edge connector). UNVERIFIED: light polarity (F7), microphone bias (F7).
LIGHT_ADC = 39
# Light sensor ADC set-up. Measured on a real Fox:bit (2026-12-28): the sensor stays below 0.1 V, where the ESP32 ADC is
# dead at 11 dB (dark ~0, white ~0), but at 0 dB it reads dark ~5 / white ~3460 (raw u16 mean). So the Fox:bit reads at
# 0 dB and LIGHT_FULL_U16 is the raw reading that counts as 255 (readings above it are clamped).
LIGHT_ATTEN = "0DB"
LIGHT_FULL_U16 = 3600
SOUND_ADC = 35

# Touch pads in the order of the TouchPad enum: P, Y, T, H, O, N.
# P = the logo pad (GPIO27), Y T H O N = the five free touch capable edge pins P0, P1, P2, P6, P12.
# UNVERIFIED: reading and a sensible threshold of the pads (F9); the runtime uses a relative 30 % rule.
TOUCH_PINS = (27, 12, 14, 32, 2, 15)
TOUCH_RISES = False     # the ESP32 touch reading FALLS when a pad is touched

# Edge connector pin -> GPIO (docs/pins-foxbit.md; P17 / P18 are 3.3 V contacts without a GPIO)
EDGE = {
    0: 12, 1: 14, 2: 32, 3: 13, 4: 27, 5: 0, 6: 2, 7: 25, 8: 17, 9: 16, 10: 26,
    11: 4, 12: 15, 13: 18, 14: 19, 15: 23, 16: 5, 19: 22, 20: 21,
}

# ---- pin safety (used by espbits.pins for the edge pin API, NeoPixel strips and Super:bit) ----
# GPIOs the ESP32 cannot drive as outputs (none of them is on the edge connector).
INPUT_ONLY = (34, 35, 36, 37, 38, 39)
# GPIOs sampled at reset. GPIO0 (button A) stays refused as an output.
STRAPPING = (0, 2, 12, 15, 5)
# Strapping pins that may nevertheless be outputs on this board (decision of task 206): P0 = GPIO12 (Super:bit buzzer),
# P6 = GPIO2, P12 = GPIO15 (Super:bit RGB strip), P16 = GPIO5 (only SDIO timing). Risk: an add-on that pulls P0 high at
# reset stops the board from booting (F12, docs/pins-foxbit.md). Empty this tuple to refuse them again.
STRAPPING_OUT_OK = (12, 2, 15, 5)
# GPIOs with an analog input that keeps working while WiFi is on (ESP32 ADC1).
ADC_PINS = (32, 33, 34, 35, 36, 37, 38, 39)
# GPIOs on ADC2: analog input only while WiFi is off.
ADC2_PINS = (0, 2, 4, 12, 13, 14, 15, 25, 26, 27)
# GPIOs used by the board itself: gpio -> (owner, may be read as an input). GPIO36 (supply current) is reserved
# for a later block; the SD card pins P13 .. P16 are not reserved because no block uses the card.
RESERVED = {
    0: ("button A", True), 4: ("button B", True), 27: ("touch pad", True), 13: ("on-board LED matrix", False),
    33: ("buzzer", False), 39: ("light sensor", True), 35: ("microphone", True), 36: ("current sensor", True),
    21: ("I2C SDA", False), 22: ("I2C SCL", False),
}
# Super:bit expansion board (PCA9685 on the shared I2C bus, 0x40 does not collide with 0x38 / 0x6A / 0x6B)
SUPERBIT_ADDR = 0x40
