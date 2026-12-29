# matrixbit.py - pin map and device table of the Matrix-bit board (ESP32, mPython compatible).
#
# UNVERIFIED: the Matrix-bit follows the mPython ("Zhangkong") reference design, so the GPIO numbers
# are the same as on the iot:bit (docs/pins-iotbit.md); the vendor edge diagram only prints P-numbers
# (docs/pins-matrixbit.md). The OLED and magnetometer chips are not documented, so
# the runtime probes common addresses and degrades gracefully when nothing answers.

NAME = "matrixbit"
TITLE = "Matrix-bit"

# ---- capabilities ----
HAS_OLED = True
HAS_SOUND = True
TRANSPORTS = ("ble", "espnow", "mqtt")   # wireless upload transports the hardware can run (names of runtime/espbits/_xport.py)
HAS_BLE = "ble" in TRANSPORTS   # kept for the Bluetooth code and docs
MATRIX = None
# The OLED is a 0.96" 128x64 panel; the controller is assumed to be an SSD1306 at 0x3C (0x3D alternate).
OLED_PROBE = (0x3C, 0x3D)

# I2C bus shared by OLED, accelerometer and magnetometer (P19 = SCL, P20 = SDA)
I2C_ID = 0
I2C_SDA = 23
I2C_SCL = 22
I2C_FREQ = 400000

OLED_ADDR = 0x3C
OLED_WIDTH = 128
OLED_HEIGHT = 64
# the chip is not known: "auto" reads the RAM back over I2C (SH1106 yes, SSD1306 no) and falls back to SSD1306
OLED_CONTROLLER = "auto"

# Accelerometer candidates in probing order. The V2.00 board in the photo carries a QMI8658 (marking 8658), so it comes
# first; the MSA300 (0x26 / 0x62) stays as fallback for other revisions that follow the older mPython design.
# The magnetometer (marking 5983 = MMC5983MA, usually 0x30) has no block, so it is not probed.
IMU_CANDIDATES = (("qmi8658", 0x6B), ("qmi8658", 0x6A), ("msa300", 0x26), ("msa300", 0x62))
# Mounting of the QMI8658 on the V2.00 (photo of the back, edge connector at the left): same as on the iot:bit, pin 1 dot
# top left, so X points away from the edge connector (logo side), Y towards the GND end (right seen from the front),
# Z out of the back. x = -raw Y, y = +raw X, z = -raw Z (details in boards/iotbit.py). Derived from the photo, unconfirmed.
# The dict form limits it to the QMI8658: the orientation of an MSA300 on another revision is unknown, so it stays raw.
IMU_AXES = {"qmi8658": (1, 0, 2)}
IMU_SIGN = {"qmi8658": (-1, 1, -1)}

# RGB LEDs (WS2812, "PIXELS" = P7)
LED_PIN = 17
LED_COUNT = 3
LED_BRIGHTNESS = 255

# Buttons (active low): A = P5 / BOOT0 = GPIO0, B = P11 / BOOT2 = GPIO2
BUTTON_A = 0
BUTTON_B = 2

# Passive buzzer ("BUZZ" = P6)
BUZZER_PIN = 16

# Light (P4) and sound (P10) sensors
LIGHT_ADC = 39
# Light sensor ADC set-up: 11 dB attenuation, the whole u16 range maps to 0..255 (see boards/foxbit.py for the exception)
LIGHT_ATTEN = "11DB"
LIGHT_FULL_U16 = 65535
SOUND_ADC = 36

# Touch pads P, Y, T, H, O, N = P23 .. P28
TOUCH_PINS = (27, 14, 12, 13, 15, 4)
TOUCH_RISES = False

# Edge connector pin -> GPIO. The diagram shows P0-P11, P13-P16, P19, P20, P23-P28; P12 is not connected.
EDGE = {
    0: 33, 1: 32, 2: 35, 3: 34, 4: 39, 5: 0, 6: 16, 7: 17, 8: 26, 9: 25, 10: 36,
    11: 2, 13: 18, 14: 19, 15: 21, 16: 5, 19: 22, 20: 23,
    23: 27, 24: 14, 25: 12, 26: 13, 27: 15, 28: 4,
}

# ---- pin safety (same rules as the iot:bit) ----
INPUT_ONLY = (34, 35, 36, 37, 38, 39)
STRAPPING = (0, 2, 12, 15)
ADC_PINS = (32, 33, 34, 35, 36, 37, 38, 39)
RESERVED = {
    0: ("button A", True), 2: ("button B", True), 16: ("buzzer", False), 17: ("on-board RGB LEDs", False),
    22: ("I2C SCL", False), 23: ("I2C SDA", False), 39: ("light sensor", True), 36: ("microphone", True),
}
SUPERBIT_ADDR = 0x40
