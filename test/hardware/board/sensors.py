# sensors.py - raw and API values of the Fox:bit sensors, nobody touches the board (reads only, the LEDs are the only outputs).
# Prints `@KEY json` lines: light / sound / current statistics and the raw accelerometer at every range.
import json, machine, time, gc
from espbits.api import *
from espbits import _board
_board.use("__BOARD_ID__")   # select the board under test first (the runtime default is the iot:bit); hwlib.run_file fills in config.BOARD_ID
led.show_color(0)
time.sleep_ms(300)

def stat(pin, atten, n=300):
    a = machine.ADC(machine.Pin(pin), atten=atten)
    v = [a.read_u16() for _ in range(n)]
    uv = [a.read_uv() for _ in range(20)]
    return [min(v), sum(v) // n, max(v), sum(uv) // 20]

A = machine.ADC
for name, atten in (("0dB", A.ATTN_0DB), ("2.5dB", A.ATTN_2_5DB), ("6dB", A.ATTN_6DB), ("11dB", A.ATTN_11DB)):
    print("@light_off_" + name, json.dumps(stat(39, atten)))
led.show_color(0xFFFFFF); time.sleep_ms(400)
for name, atten in (("0dB", A.ATTN_0DB), ("11dB", A.ATTN_11DB)):
    print("@light_white_" + name, json.dumps(stat(39, atten)))
print("@light_api_white", input.light_level())
led.show_color(0); time.sleep_ms(300)
print("@light_api_off", input.light_level())
print("@sound_raw_quiet", json.dumps(stat(35, A.ATTN_11DB, 1000)))
print("@sound_api_quiet", json.dumps([input.sound_level() for _ in range(5)]))
print("@accel_api", json.dumps([input.acceleration(d) for d in (0, 1, 2)]))

# accelerometer: raw counts at every full scale (the digital scaling must follow the range exactly)
i2c = machine.I2C(0, scl=machine.Pin(22), sda=machine.Pin(21), freq=400000)
addr = 0x6B
print("@imu_whoami", i2c.readfrom_mem(addr, 0, 1)[0])
def raw_mean(n=40):
    s = [0, 0, 0]
    for _ in range(n):
        d = i2c.readfrom_mem(addr, 0x35, 6)
        for k in range(3):
            v = d[2 * k] | (d[2 * k + 1] << 8)
            s[k] += v - 65536 if v > 32767 else v
        time.sleep_ms(10)
    return [x // n for x in s]
i2c.writeto_mem(addr, 0x02, b"\x40")
res = {}
for fs, lsb in ((0, 16384), (1, 8192), (2, 4096), (3, 2048)):
    i2c.writeto_mem(addr, 0x03, bytes([(fs << 4) | 0x06]))
    i2c.writeto_mem(addr, 0x08, b"\x01")
    time.sleep_ms(120)
    m = raw_mean()
    mag = (m[0] ** 2 + m[1] ** 2 + m[2] ** 2) ** 0.5
    res["fs%d" % fs] = {"raw": m, "lsb_per_g": lsb, "g": round(mag / lsb, 4)}
print("@imu_ranges", json.dumps(res))
# restore the runtime's range setting (+-4 g)
i2c.writeto_mem(addr, 0x03, b"\x16")
print("@imu_ctrl", [hex(i2c.readfrom_mem(addr, r, 1)[0]) for r in (2, 3, 4, 5, 6, 7, 8)])
print("@current_off", json.dumps(stat(36, A.ATTN_11DB)))
print("@buttons", [machine.Pin(0, machine.Pin.IN, machine.Pin.PULL_UP).value(), machine.Pin(4, machine.Pin.IN, machine.Pin.PULL_UP).value()])
print("@touch_idle", json.dumps([machine.TouchPad(machine.Pin(27)).read() for _ in range(5)]))
