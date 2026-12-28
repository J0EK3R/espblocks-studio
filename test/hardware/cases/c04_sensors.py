# c04_sensors.py - sensors of the Fox:bit with nobody touching it, LED output seen by the camera.
"""Sensor and LED cases."""
import suite
import hwlib

R = hwlib.RESULTS


@suite.case("sensors.values", "light, sound, accelerometer (all ranges), current, buttons idle", "sensors")
def sensors(board):
    v = board.values(board.run_file("sensors.py", 90))
    R.add("sensors.raw", "INFO", "raw sensor statistics", **v)
    # accelerometer: gravity must read 1 g within 5 % at the runtime's range, and the counts must follow the range
    g = {k: r["g"] for k, r in v["imu_ranges"].items()}
    R.add("sensors.imu.gravity", "PASS" if abs(g["fs1"] - 1.0) < 0.05 else "FAIL", "gravity magnitude at +-4 g (runtime range) = %.3f g; all ranges %s" % (g["fs1"], g), ranges=v["imu_ranges"])
    R.add("sensors.imu.axes", "PASS" if v["accel_api"][1] > 700 and abs(v["accel_api"][0]) < 200 and abs(v["accel_api"][2]) < 200 else "FAIL",
          "board upright on the edge connector: x, y, z = %s (y must be about +1000)" % v["accel_api"])
    R.add("sensors.buttons.idle", "PASS" if v["buttons"] == [1, 1] else "FAIL", "A, B released read %s" % v["buttons"])
    R.add("sensors.imu.id", "PASS" if v["imu_whoami"] == 5 else "FAIL", "QMI8658C WHO_AM_I = %s" % v["imu_whoami"])


@suite.case("sensors.leds", "pixel order and colours by camera", "sensors")
def leds(board):
    if not hwlib.Camera.available():
        R.add("sensors.leds", "SKIP", "no camera configured")
        return
    board.run_file("leds_corners.py")
    p = hwlib.Camera.snap("leds_corners")
    R.add("sensors.leds", "INFO", "corners red top left, green top right, yellow below red, blue bottom right: see the picture", shot=p)
    board.run("from espbits.api import *\nuse_board('foxbit')\nled.show_color(0)\n")
