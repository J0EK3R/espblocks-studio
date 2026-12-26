# espbits - device-side runtime of ESPBlocks Studio (MicroPython).
#
# The editor converts blocks/JavaScript to Python text that calls the API modules of this
# package (basic, input, music, led, oled, ...). `espbits.api` is the single import used by
# generated programs; `espbits.boot` is called from /main.py and runs /program.py.
VERSION = "0.1.0"
