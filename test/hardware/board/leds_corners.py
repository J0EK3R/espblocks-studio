# leds_corners.py - four coloured pixels in the corners at the default brightness (40).
from espbits.api import *
from espbits import _board
_board.use("__BOARD_ID__")   # select the board under test first (the runtime default is the iot:bit); hwlib.run_file fills in config.BOARD_ID
led.show_color(0)
led.plot_color(0, 0, 0xFF0000)
led.plot_color(6, 0, 0x00FF00)
led.plot_color(0, 1, 0xFFFF00)
led.plot_color(6, 4, 0x0000FF)
