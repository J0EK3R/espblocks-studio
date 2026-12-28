# config.py - settings of the hardware test suite. Everything comes from environment variables so that no private host
# name, address or credential lives in this public repository (see README.md). Defaults suit a Raspberry Pi with one
# Fox:bit on /dev/ttyUSB0.
"""Environment driven configuration shared by the runner, the cases and the helpers."""
import os

# Folder that holds the venvs, the site and the logs on the machine the board is plugged into.
BENCH_DIR = os.environ.get("ESPB_HW_DIR", os.path.expanduser("~/espblocks-bench"))
# The only serial port the suite may open.
PORT = os.environ.get("ESPB_HW_PORT", "/dev/ttyUSB0")
# USB ids of the board's USB serial chip (CH340 = 1a86:7523): used for the browser policy and the port filter.
USB_VID = int(os.environ.get("ESPB_HW_USB_VID", "0x1a86"), 16)
USB_PID = int(os.environ.get("ESPB_HW_USB_PID", "0x7523"), 16)
# Board id of the editor (foxbit / iotbit / matrixbit / webbitv2).
BOARD_ID = os.environ.get("ESPB_HW_BOARD", "foxbit")
# JPEG snapshot URL of a camera that looks at the front of the board (optional; cases that need it are skipped).
CAMERA_URL = os.environ.get("ESPB_HW_CAMERA_URL", "")
# Motor case (c05) is destructive for nothing but moves hardware: it only runs when BOTH are set (e.g. M1 and S1).
HW_MOTOR = os.environ.get("ESPB_HW_MOTOR", "")
HW_SERVO = os.environ.get("ESPB_HW_SERVO", "")
# JPEG snapshot URL of the camera that watches the motor and the servo (optional; the motor case then saves no frames).
MOTOR_CAMERA_URL = os.environ.get("ESPB_HW_MOTOR_CAMERA_URL", "")
# Output directory of one run (results.jsonl, logs, shots).
OUT_DIR = os.environ.get("ESPB_HW_OUT", os.path.join(BENCH_DIR, "out"))
# Directory with the built editor (built/packaged of this repository), served on localhost.
SITE_DIR = os.environ.get("ESPB_HW_SITE", os.path.join(BENCH_DIR, "site", "packaged"))
# Local web server port of the editor. The browser policy (see README.md) must allow exactly this origin.
SITE_PORT = int(os.environ.get("ESPB_HW_SITE_PORT", "8123"))
# File with ssid= / password= lines of the 2.4 GHz WiFi the board may join. It stays on the machine; it is never logged.
WIFI_CONF = os.environ.get("ESPB_HW_WIFI_CONF", os.path.join(BENCH_DIR, "wifi.conf"))
# MQTT broker of the local network (host:port, plain TCP) used for the WiFi upload tests; empty = those cases are skipped.
MQTT_HOST = os.environ.get("ESPB_HW_MQTT_HOST", "")
MQTT_PORT = int(os.environ.get("ESPB_HW_MQTT_PORT", "1883"))
# Public broker used for the wss preset test.
WSS_URL = os.environ.get("ESPB_HW_WSS_URL", "wss://broker.hivemq.com:8884/mqtt")
# Soak duration in minutes (the real test takes 30).
SOAK_MINUTES = float(os.environ.get("ESPB_HW_SOAK_MINUTES", "30"))
# Interpreter tools (the venv with mpremote / esptool / bleak).
VENV = os.environ.get("ESPB_HW_VENV", os.path.join(BENCH_DIR, "venv"))
