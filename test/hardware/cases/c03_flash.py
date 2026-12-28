# c03_flash.py - firmware flash with the editor's own flasher (esptool-js over the browser's Web Serial), at three speeds,
# verified with esptool as a reference, followed by the runtime install of the flasher dialog. The flasher erases the whole chip
# (also the files of the user): the runner restores them at the end.
"""Flasher cases."""
import json
import os
import subprocess
import time

import suite
import hwlib
import editor
import config

R = hwlib.RESULTS


def pinned_firmware():
    """Path of the pinned ESP32 image inside the served site (name from scripts/firmware.json is not needed: the only ESP32 .bin)."""
    d = os.path.join(config.SITE_DIR, "firmware")
    return os.path.join(d, [f for f in os.listdir(d) if f.startswith("ESP32_GENERIC-")][0])


def esptool(args, timeout=240):
    """Runs the reference esptool at 230400 baud (the one speed that reads reliably through this CH340)."""
    p = subprocess.run([hwlib.venv_bin("esptool"), "--port", config.PORT, "--baud", "230400"] + args, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout + p.stderr


def flash_with_editor(baud):
    """One run of the flasher dialog; returns (ok, seconds, status text, log tail)."""
    ed = editor.Editor()
    try:
        ed.open()
        ed.header("#esp-flash-button")
        ed.page.select_option("#esp-flasher-baud", str(baud))
        t0 = time.time()
        ed.page.locator("#esp-flasher-start").click()
        ok = True
        try:
            ed.page.wait_for_function("() => /MicroPython was flashed|failed|Failed/i.test(document.querySelector('#esp-flasher-status').textContent + document.querySelector('#esp-flasher-error').textContent)", timeout=420000)
        except Exception:
            ok = False
        seconds = time.time() - t0
        status = ed.page.locator("#esp-flasher-status").text_content()
        err = ed.page.locator("#esp-flasher-error").text_content()
        log = ed.page.locator("#esp-flasher-log").text_content()
        ok = ok and "flashed and verified" in status
        install = None
        if ok:
            t1 = time.time()
            ed.page.locator("#esp-flasher-install").click()
            ed.page.wait_for_function("() => /Runtime installed|failed|Failed/i.test(document.querySelector('#esp-flasher-status').textContent + document.querySelector('#esp-flasher-error').textContent)", timeout=300000)
            install = time.time() - t1
            status += " | " + ed.page.locator("#esp-flasher-status").text_content()
        return ok, seconds, install, status, err, log[-700:]
    finally:
        ed.close()


@suite.case("flash.speeds", "editor flasher at 230400 / 460800 / 921600, verify with esptool, install runtime", "flash")
def flash_speeds(board):
    for baud in (230400, 460800, 921600):
        ok, secs, install, status, err, log = flash_with_editor(baud)
        R.add("flash.editor.%d" % baud, "PASS" if ok else "FAIL", "%.0f s flash, runtime install %s s" % (secs, "%.0f" % install if install else "-"),
              seconds=secs, install_seconds=install, ui_status=status, error=err, log=log)
        if ok:
            rc, out = esptool(["verify-flash", "0x1000", pinned_firmware()])
            R.add("flash.verify.%d" % baud, "PASS" if rc == 0 and "Verification successful" in out else "FAIL", "esptool verify_flash after the editor flash", tail=out[-300:])
            time.sleep(1)
            v = board.values(board.run_file("identity.py"))
            R.add("flash.boot.%d" % baud, "PASS" if "lib" in v["files"] else "FAIL", "board boots after flash + runtime install", **v)
