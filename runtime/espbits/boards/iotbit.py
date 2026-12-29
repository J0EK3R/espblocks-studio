# iotbit.py - pin map and device table of the iot:bit board (ESP32-D0WD-V3).
#
# Source: vendor pin-map picture and schematic V1.6, see docs/pins-iotbit.md. Items that
# are not verified on real hardware are marked "UNVERIFIED" there and in docs/hardware-test.md.

NAME = "iotbit"
TITLE = "iot:bit"

# ---- capabilities: blocks that need a missing part raise a clear error (see _board.need) ----
HAS_OLED = True
HAS_SOUND = True
TRANSPORTS = ("ble", "espnow", "mqtt")   # wireless upload transports the hardware can run (names of runtime/espbits/_xport.py)
HAS_BLE = "ble" in TRANSPORTS   # kept for the Bluetooth code and docs
MATRIX = None           # (columns, rows) of an LED matrix, None = only the individual RGB LEDs
OLED_PROBE = ()         # addresses to probe for the OLED; () = use OLED_ADDR without probing

# I2C bus shared by OLED, IMU and magnetometer
I2C_ID = 0
I2C_SDA = 23
I2C_SCL = 22
I2C_FREQ = 400000

# 0.96" OLED, 128x64. The schematic names an SSD1306, but the fitted chip of the test board is an SH1106 (confirmed on
# the board 2026-12-29: its RAM can be read back over I2C, and with SSD1306 addressing a lit column stayed at the right
# edge and the picture sat 2 pixels too far left). "auto" reads the RAM back over I2C (SH1106 yes, SSD1306 no) so that other
# revisions with the other chip work too; any doubt gives SSD1306. The setting may also be fixed to "sh1106" or "ssd1306".
OLED_ADDR = 0x3C
OLED_WIDTH = 128
OLED_HEIGHT = 64
OLED_CONTROLLER = "auto"

# Accelerometer candidates in probing order: (driver, I2C address). The QMI8658C is on the schematic.
IMU_CANDIDATES = (("qmi8658", 0x6B),)
# Mounting of the chip (V1.6 photo of the back, edge connector at the left): the pin 1 dot is top left and the marking reads
# downwards, so the QMI8658 axes are X to the right (away from the edge connector, towards the logo side), Y up (towards the
# GND end of the edge connector = right when seen from the front) and Z out of the back (the right handed frame of the
# datasheet turned by 90 degrees; the Fox:bit silkscreen axis cross shows the same chip turned the other way).
# At rest the axis that points up reads +1 g. Our convention wants: x (tilt right) = -raw Y (the right edge down means the
# raw Y axis points down), y (logo up) = +raw X, z (flat, front up) = -raw Z (Z points out of the back = down).
# Derived from the photo, not yet confirmed on the running board (docs/hardware-test.md item 9).
IMU_AXES = (1, 0, 2)
IMU_SIGN = (-1, 1, -1)

# 3x WS2812B in a chain
LED_PIN = 17
LED_COUNT = 3
LED_BRIGHTNESS = 255    # initial global brightness

# Buttons (active low). A shares GPIO0 with the boot strap, B is GPIO2.
BUTTON_A = 0
BUTTON_B = 2

# Passive buzzer behind an NPN transistor, driven by PWM
BUZZER_PIN = 16

# Analog sensors (ESP32 ADC1, input only pins); LIGHT_ADC may be a tuple (the readings are averaged)
LIGHT_ADC = 39
# Light sensor ADC set-up: 11 dB attenuation, the whole u16 range maps to 0..255 (see boards/foxbit.py for the exception)
LIGHT_ATTEN = "11DB"
LIGHT_FULL_U16 = 65535
SOUND_ADC = 36

# Touch pads in the order of the TouchPad enum: P, Y, T, H, O, N
TOUCH_PINS = (27, 14, 12, 13, 15, 4)
TOUCH_RISES = False     # the ESP32 touch reading FALLS when a pad is touched

# Edge connector pin -> GPIO (P12 is not connected on this board, P17/P18 do not exist)
EDGE = {
    0: 33, 1: 32, 2: 35, 3: 34, 4: 39, 5: 0, 6: 16, 7: 17, 8: 26, 9: 25, 10: 36,
    11: 2, 13: 18, 14: 19, 15: 21, 16: 5, 19: 22, 20: 23,
    23: 27, 24: 14, 25: 12, 26: 13, 27: 15, 28: 4,
}

# ---- pin safety (used by espbits.pins for the edge pin API, NeoPixel strips and Super:bit) ----
# GPIOs the ESP32 cannot drive as outputs (34..39 have no output driver).
INPUT_ONLY = (34, 35, 36, 37, 38, 39)
# GPIOs with an analog input that keeps working while WiFi is on (ESP32 ADC1).
ADC_PINS = (32, 33, 34, 35, 36, 37, 38, 39)
# GPIOs sampled at reset: a wrong level can prevent the boot. Refused as outputs.
STRAPPING = (0, 2, 12, 15)
# GPIOs used by the board itself: gpio -> (owner, may be read as an input).
RESERVED = {
    0: ("button A", True), 2: ("button B", True), 16: ("buzzer", False), 17: ("on-board RGB LEDs", False),
    22: ("I2C SCL", False), 23: ("I2C SDA", False), 39: ("light sensor", True), 36: ("microphone", True),
}
# Super:bit expansion board (PCA9685 on the shared I2C bus)
SUPERBIT_ADDR = 0x40
