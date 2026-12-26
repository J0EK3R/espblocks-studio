# run_all.py - minimal test runner for the MicroPython unix port (no unittest/pytest there).
#
# Usage: MICROPYPATH=runtime:runtime/tests/fakes:runtime/tests micropython runtime/tests/run_all.py
# Runs every test_* function of every test module and prints a summary; exit code 1 on failure.

import sys

MODULES = ("test_api", "test_sched", "test_input", "test_music", "test_oled", "test_led", "test_boot", "test_pins",
           "test_superbit", "test_neopixel", "test_umqtt", "test_iot", "test_boards", "test_foxbit", "test_bleproto", "test_ble", "test_aes", "test_seccha", "test_xport", "test_enow", "test_wifiup", "test_bridge", "test_radio")

passed = 0
failed = 0
for modname in MODULES:
    mod = __import__(modname)
    for name in dir(mod):
        if name.startswith("test_"):
            try:
                getattr(mod, name)()
                passed += 1
            except Exception as e:
                failed += 1
                print("FAIL %s.%s" % (modname, name))
                sys.print_exception(e)
print("micropython runtime tests: %d passed, %d failed" % (passed, failed))
sys.exit(1 if failed else 0)
