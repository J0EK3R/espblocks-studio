#!/bin/sh
# run_mp.sh - runs the runtime tests under the real MicroPython unix port.
# The binary must be built with MICROPY_PY_THREAD_GIL=1 like the ESP32 port (see docs/versions.md), else tests fail at random.
# MICROPYTHON can point to the binary (default: ~/tools/micropython-v1.29.0/bin/micropython).
cd "$(dirname "$0")/../.."
MP="${MICROPYTHON:-$HOME/tools/micropython-v1.29.0/bin/micropython}"
MICROPYPATH="runtime:runtime/tests/fakes:runtime/tests:runtime/tests/progs" exec "$MP" runtime/tests/run_all.py
