# identity.py - prints machine facts of the board as `@KEY json` lines (reads only).
import os, gc, json, machine, esp
print("@uname", json.dumps(str(os.uname())))
print("@flash_mb", esp.flash_size() // 1048576)
s = os.statvfs('/')
print("@fs_free_kb", s[0] * s[3] // 1024)
print("@files", json.dumps(sorted(os.listdir('/'))))
gc.collect()
print("@heap_free", gc.mem_free())
i = machine.I2C(0, scl=machine.Pin(22), sda=machine.Pin(21), freq=100000)
print("@i2c", json.dumps([hex(a) for a in i.scan()]))
