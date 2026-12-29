# webbitv2.py - pin map and device table of the Web-bit V2 board (ESP32-S2, native USB).
#
# Source: the vendor GPIO table (docs/pins-webbit-v2.md). Verified on a board (PCB V2.0.1, 2026-12-28 / 2026-12-29): LED matrix,
# buttons, touch, buzzer, light sensors; the thermistor is not used yet.
# Differences to the iot:bit: a 5x5 WS2812 matrix replaces the OLED and the three RGB LEDs, two
# light sensors and a thermistor replace the microphone, there is no accelerometer, and the touch
# reading of the ESP32-S2 RISES when a pad is touched.

NAME = "webbitv2"
TITLE = "Web-bit V2"

# ---- capabilities ----
HAS_OLED = False
HAS_SOUND = False
TRANSPORTS = ("espnow", "mqtt")   # wireless upload transports the hardware can run (names of runtime/espbits/_xport.py)
HAS_BLE = "ble" in TRANSPORTS   # kept for the Bluetooth code and docs
MATRIX = (5, 5)         # columns, rows; the logical index is y * 5 + x everywhere (blocks, trace, simulator)
# Wiring order of the strip: column by column starting at the top right, going down (vendor "5*5 LED Sequential List",
# front view, edge connector down; rows top to bottom: 20 15 10 5 0 / 21 16 11 6 1 / ... / 24 19 14 9 4).
# Confirmed on a real board (camera check 2026-12-28, raw neopixel write: pixel 0 top right, 4 bottom right, 20 top left). led._show() applies it via _board.matrix_perm().
MATRIX_ORDER = "cols"
MATRIX_FLIP_X = True
MATRIX_FLIP_Y = False
OLED_PROBE = ()

# I2C bus on the edge connector (P19 = SCL = GPIO16, P20 = SDA = GPIO15); no on-board devices
I2C_ID = 0
I2C_SDA = 15
I2C_SCL = 16
I2C_FREQ = 400000

# No OLED / accelerometer: the placeholders keep the table complete, the blocks raise errors first
OLED_ADDR = 0x3C
OLED_WIDTH = 128
OLED_HEIGHT = 64
OLED_CONTROLLER = "ssd1306"
IMU_CANDIDATES = ()

# 5x5 WS2812 matrix on GPIO18. The brightness starts low: full white is painfully bright.
LED_PIN = 18
LED_COUNT = 25
LED_BRIGHTNESS = 40

# Buttons (active low)
BUTTON_A = 38
BUTTON_B = 33

# Buzzer on P0 = GPIO17
BUZZER_PIN = 17

# Light sensors left (GPIO12) and right (GPIO13), both ADC2: the level is their average (brighter = higher, verified).
# On this S2 the readings also work with the WiFi station active and ESP-NOW running (measured 2026-12-29, noisier while
# sending). Thermistor on GPIO14 (no block yet).
LIGHT_ADC = (12, 13)
# Light sensor ADC set-up: 11 dB attenuation, the whole u16 range maps to 0..255 (see boards/foxbit.py for the exception)
LIGHT_ATTEN = "11DB"
LIGHT_FULL_U16 = 65535
SOUND_ADC = None

# The ESP32-S2 has no P/Y/T/H/O/N pads: the six touch blocks use the touch capable edge pins
# P1 .. P6 (GPIO1 .. GPIO6). The touch reading of the S2 rises when a pad is touched.
TOUCH_PINS = (1, 2, 3, 4, 5, 6)
TOUCH_RISES = True

# Edge connector pin -> GPIO (vendor table; P17 / P18 do not exist)
EDGE = {
    0: 17, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 21,
    13: 36, 14: 37, 15: 35, 16: 34, 19: 16, 20: 15,
}

# ---- pin safety (ESP32-S2) ----
# Only GPIO46 is input only; GPIO0 / 45 / 46 are strapping pins (none of them is on the edge connector).
INPUT_ONLY = (46,)
STRAPPING = (0, 45, 46)
# ADC1 = GPIO1 .. GPIO10 keeps working while WiFi is on.
ADC_PINS = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
RESERVED = {
    17: ("buzzer", False), 18: ("on-board LED matrix", False), 16: ("I2C SCL", False), 15: ("I2C SDA", False),
    38: ("button A", True), 33: ("button B", True), 14: ("thermistor", True), 12: ("left light sensor", True),
    13: ("right light sensor", True),
}
SUPERBIT_ADDR = 0x40
