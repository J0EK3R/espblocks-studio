# ble_campaign.py - Bluetooth upload campaign against a REAL board with the REAL editor in Chromium (task 232).
#
# Runs ON the machine the board is plugged into (a Raspberry Pi with a Bluetooth adapter, see README.md). The editor is the built
# site; Web Bluetooth is the browser's own (BlueZ), the device chooser is answered over the DevTools protocol. The board is read
# and reset over its USB serial port between the uploads, so the content of its files is checked, not only the editor's message.
#
# usage: python ble_campaign.py <stage> [...]
#   uploads N          N uploads in a row (the 1st with a full runtime update, the 5th with a large program, the last with a full update)
#   wrongpin           stored PIN is wrong: the dialog asks, the right PIN uploads
#   interrupt          the link is cut in the middle of a large upload: old files intact, the old program starts, a new attempt works
#   status             what is on the board (no PIN, no secrets)
# Environment: ESPB_HW_BLEPIN (bench PIN, never printed), ESPB_HW_BLENAME (name of the board), ESPB_HW_SITE, ESPB_HW_PORT, ESPB_HW_BOARD (see config.py).
"""Bluetooth upload campaign."""
import asyncio
import hashlib
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config
import devices_bench as db
from editor import serve_site
from playwright.async_api import async_playwright

PIN = os.environ.get("ESPB_HW_BLEPIN", "")
# Bluetooth name (or prefix) of the board under test; needed when several boards with Bluetooth upload are in range
BLE_NAME = os.environ.get("ESPB_HW_BLENAME") or "ESPBlocks-"
MPREMOTE = [os.path.join(config.VENV, "bin", "mpremote"), "connect", config.PORT, "resume"]
BUNDLE = os.path.join(os.path.dirname(config.SITE_DIR.rstrip("/")), "runtime-bundle.json")


# ---------------------------------------------------------------- the board over USB
def board(*args, timeout=90):
    """Runs one mpremote command (without a soft reset: a soft reset with Bluetooth active crashes this runtime) and returns stdout."""
    r = subprocess.run(MPREMOTE + list(args), capture_output=True, timeout=timeout)
    if r.returncode:
        raise RuntimeError("mpremote %s failed: %s" % (args[:2], r.stderr.decode(errors="replace")[-300:]))
    return r.stdout


def board_text(path):
    """Content of a file on the board (None when missing)."""
    try:
        return board("fs", "cat", ":" + path).decode()
    except RuntimeError:
        return None


def board_files(root="/lib/espbits"):
    """{path: sha256 hex} of every file below `root` on the board, computed on the board."""
    code = ("import os,hashlib,binascii\n"
            "def w(d):\n"
            " for e in os.ilistdir(d):\n"
            "  p=d+'/'+e[0]\n"
            "  if e[1]==0x4000: w(p)\n"
            "  else:\n"
            "   h=hashlib.sha256()\n"
            "   f=open(p,'rb')\n"
            "   while True:\n"
            "    b=f.read(512)\n"
            "    if not b: break\n"
            "    h.update(b)\n"
            "   f.close()\n"
            "   print(p,binascii.hexlify(h.digest()).decode())\n"
            "w(%r)\n" % root)
    out = board("exec", code).decode().split("\n")
    return dict(line.strip().split(" ", 1) for line in out if line.strip().count(" ") == 1)


def touch_runtime():
    """Appends a comment line to every runtime file: the editor must then rewrite ALL of them (a full runtime update)."""
    code = ("import os\n"
            "n=0\n"
            "def w(d):\n"
            " global n\n"
            " for e in os.ilistdir(d):\n"
            "  p=d+'/'+e[0]\n"
            "  if e[1]==0x4000: w(p)\n"
            "  else:\n"
            "   f=open(p,'a')\n"
            "   f.write('\\n# bench\\n')\n"
            "   f.close()\n"
            "   n+=1\n"
            "w('/lib/espbits')\n"
            "print(n)\n")
    return int(board("exec", code).decode().strip())


def hard_reset(read_seconds=0.0):
    """Resets the chip over RTS (never over Ctrl-D) and returns the console text of the next `read_seconds`."""
    import serial
    s = serial.Serial()
    s.port, s.baudrate, s.timeout = config.PORT, 115200, 0.2
    s.dtr, s.rts = False, False
    s.open()
    s.rts = True
    time.sleep(0.2)
    s.rts = False
    end, buf = time.time() + read_seconds, b""
    while time.time() < end:
        buf += s.read(500)
    s.close()
    return buf.decode("latin1")


async def wait_advertising(seconds=40):
    """Waits until a scan sees the board (bleak, own scan; the editor's browser needs it to be there). Returns its name or None."""
    from bleak import BleakScanner
    end = time.time() + seconds
    while time.time() < end:
        found = await BleakScanner.discover(timeout=4.0, return_adv=True)
        for _a, (dev, adv) in found.items():
            if (adv.local_name or dev.name or "").startswith(BLE_NAME):
                return adv.local_name or dev.name
    return None


def bundle():
    """The runtime bundle of the site under test: {version, files}."""
    with open(BUNDLE) as f:
        return json.load(f)


def runtime_matches_bundle():
    """(ok, differences): every runtime file on the board equals the bundle (content), VERSION included, no .part files."""
    b = bundle()
    on_board = board_files()
    diffs = []
    for rel, text in b["files"].items():
        want = hashlib.sha256(text.encode()).hexdigest()
        have = on_board.pop("/lib/espbits/" + rel, None)
        if have != want:
            diffs.append(rel)
    ver = on_board.pop("/lib/espbits/VERSION", None)
    if ver != hashlib.sha256(b["version"].encode()).hexdigest():
        diffs.append("VERSION")
    diffs += ["extra:" + p for p in on_board]
    return not diffs, diffs


# ---------------------------------------------------------------- programs
def small_program(k):
    """A small program with a marker the console shows when the board starts it."""
    return 'console.log("BENCHSTART:%s")\nbasic.showString("%s")\n' % (k, str(k)[:1])


def large_program(k, lines=260):
    """A larger program (about 17 KB of Python) with the same marker."""
    body = "".join('console.log("%s %03d %s")\n' % (k, i, "0123456789abcdef" * 3) for i in range(lines))
    return 'console.log("BENCHSTART:%s")\n%s' % (k, body)


# ---------------------------------------------------------------- one upload in the browser
async def upload_once(pw, program, storage_pin=None, interrupt_after=None, pin_dialog=None):
    """Opens the editor, presses Download and waits for the result. Returns (seconds, notices, flags).

    interrupt_after: cut the Bluetooth link after that many large writes. pin_dialog: PIN to type into the dialog (wrong stored PIN)."""
    storage = {"espblocks.ble.pending": storage_pin or PIN, "espblocks.connection": "ble"}
    browser, page, _ = await db.open_editor(pw, None, config.BOARD_ID, storage, ble="real", program=program)
    flags = {"pin_dialog": False, "pin_message": ""}
    try:
        if interrupt_after is not None:
            await page.evaluate("""n => { window.__cut = 0; const c = BluetoothRemoteGATTServer.prototype.connect;
                BluetoothRemoteGATTServer.prototype.connect = async function () { window.__gatt = this; return c.call(this); };
                const w = BluetoothRemoteGATTCharacteristic.prototype.writeValueWithResponse;
                BluetoothRemoteGATTCharacteristic.prototype.writeValueWithResponse = function (v) {
                  if (v.byteLength >= 100 && ++window.__cut === n) { setTimeout(() => window.__gatt.disconnect(), 0); }
                  return w.call(this, v); }; }""", interrupt_after)
        # count the browser's connect attempts: the editor repeats a rejected gatt.connect() once by itself, which must be visible
        await page.evaluate("""() => { window.__conn = { tries: 0, fails: 0 }; const c = BluetoothRemoteGATTServer.prototype.connect;
            BluetoothRemoteGATTServer.prototype.connect = async function () { window.__conn.tries++;
              try { return await c.call(this); } catch (e) { window.__conn.fails++; throw e; } }; }""")
        await page.evaluate("window.__espNotices = []")
        t0 = time.time()
        await page.locator(".download-button:visible").first.click()
        if pin_dialog:
            await page.wait_for_selector("#esp-ble-pin-input", timeout=60000)
            flags["pin_dialog"] = True
            flags["pin_message"] = await page.locator("#esp-ble-pin-message").text_content()
            await page.locator("#esp-ble-pin-input").fill(pin_dialog)
            await page.locator("#esp-ble-pin-ok").click()
        await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error|lost/i.test(n))", timeout=240000)
        secs = time.time() - t0
        notices = [db.hwlib.scrub(n)[:200] for n in await page.evaluate("window.__espNotices")]
        flags.update(await page.evaluate("window.__conn"))
        return secs, notices, flags
    finally:
        await browser.close()


CONNECT_FAILS = []          # attempts that ended in "Could not connect" before any protocol traffic (counted, not hidden)


async def upload_retry(pw, program, tries=3, **kw):
    """upload_once, repeated when the browser could not even open the GATT connection (adapter / BlueZ state, not the protocol).

    Every such attempt is listed in CONNECT_FAILS and printed; a failure after the connection was open is never retried."""
    for attempt in range(tries):
        try:
            secs, notices, flags = await upload_once(pw, program, **kw)
        except Exception as e:                                          # e.g. the PIN dialog never appeared because the connect failed
            secs, notices, flags = -1, ["EXCEPTION %s" % type(e).__name__], {}
        if not any("Could not connect" in n or n.startswith("EXCEPTION") for n in notices) or attempt == tries - 1:
            return secs, notices, flags
        CONNECT_FAILS.append(notices[0][:60])
        print("connect failure %d (%s), trying again" % (len(CONNECT_FAILS), notices[0][:60]), flush=True)
        await asyncio.sleep(6)
        await wait_advertising()


def settle_and_check(k, expect_marker, full_runtime=False):
    """After an upload: wait for the restart, read the board over USB, then reset it and read the console. Returns a result dict."""
    time.sleep(8)
    res = {"k": k}
    prog = board_text("/program.py") or ""
    res["program_has_marker"] = ("BENCHSTART:%s" % expect_marker) in prog
    res["program_bytes"] = len(prog)
    ok, diffs = runtime_matches_bundle()
    res["runtime_equals_bundle"] = ok
    res["runtime_diffs"] = diffs[:5]
    res["part_files"] = [p for p in board_files("/") if p.endswith(".part")]
    console = hard_reset(14)
    res["started_marker"] = ("BENCHSTART:%s" % expect_marker) in console
    return res


# ---------------------------------------------------------------- stages
async def stage_uploads(pw, n):
    """N uploads in a row: 1st = full runtime update, 5th = large program, last = full runtime update again (fixed runtime)."""
    results = []
    for k in range(1, n + 1):
        full = k in (1, n)
        large = k == 5
        if full:
            touched = touch_runtime()
            hard_reset(0)
            print("upload %d: touched %d runtime files (full update expected)" % (k, touched), flush=True)
        name = await wait_advertising()
        if not name:
            results.append({"k": k, "error": "board not advertising"})
            print(results[-1], flush=True)
            continue
        prog = large_program(k) if large else small_program(k)
        try:
            secs, notices, fl = await upload_retry(pw, prog, tries=1)
        except Exception as e:                                          # a browser or board problem is a recorded failure
            secs, notices = -1, ["EXCEPTION %r" % e]
        ok = any("uploaded over Bluetooth" in x for x in notices)
        res = {"k": k, "full_runtime": full, "large": large, "seconds": round(secs, 1), "uploaded": ok, "notices": notices[:3],
               "connect_tries": fl.get("tries"), "connect_fails": fl.get("fails")}
        res.update(settle_and_check(k, k))
        results.append(res)
        print(json.dumps(res), flush=True)
    first_failed = sum(1 for r in results if (r.get("connect_fails") or 0) >= 1)
    auto_ok = sum(1 for r in results if (r.get("connect_fails") or 0) >= 1 and r.get("uploaded"))
    print("first-attempt connect failures: %d, automatic second attempts that worked: %d, final failures: %d" % (first_failed, auto_ok, sum(1 for r in results if not r.get("uploaded"))), flush=True)
    good = sum(1 for r in results if r.get("uploaded") and r.get("program_has_marker") and r.get("runtime_equals_bundle") and r.get("started_marker") and not r.get("part_files"))
    print("RESULT uploads=%d good=%d failed=%d" % (len(results), good, len(results) - good), flush=True)


async def stage_wrongpin(pw):
    """A wrong stored PIN: the dialog says so, the right PIN uploads; the board is not locked afterwards."""
    name = await wait_advertising()
    secs, notices, flags = await upload_retry(pw, small_program("W"), storage_pin="000000", pin_dialog=PIN)
    res = {"seconds": round(secs, 1), "notices": notices[:3], "dialog": flags["pin_dialog"], "message": flags["pin_message"]}
    res.update(settle_and_check("W", "W"))
    print(json.dumps(res), flush=True)


async def stage_interrupt(pw):
    """Cuts the link in the middle of a large upload; the old program (marker I1) must survive and start; then a new attempt works."""
    name = await wait_advertising()
    await upload_retry(pw, small_program("I1"))
    base = settle_and_check("I1", "I1")
    before = board_text("/program.py")
    print("baseline:", json.dumps(base), flush=True)
    await wait_advertising()
    secs, notices, _ = await upload_retry(pw, large_program("I2"), interrupt_after=12)
    print("interrupted upload after %.1f s: %s" % (secs, notices[:2]), flush=True)
    time.sleep(3)
    after = board_text("/program.py")
    res = {"program_unchanged": after == before, "part_files": [p for p in board_files("/") if p.endswith(".part")]}
    ok, diffs = runtime_matches_bundle()
    res["runtime_equals_bundle"] = ok
    console = hard_reset(14)
    res["old_program_started"] = "BENCHSTART:I1" in console
    print(json.dumps(res), flush=True)
    await wait_advertising()
    secs, notices, _ = await upload_retry(pw, small_program("I3"))
    res2 = {"retry_seconds": round(secs, 1), "retry_notices": notices[:2]}
    res2.update(settle_and_check("I3", "I3"))
    print(json.dumps(res2), flush=True)


def stage_status():
    """Prints sizes and hashes of the user files (no content, no PIN) and whether the runtime equals the bundle."""
    for p in ("/ble.json", "/program.py", "/main.py", "/boot.py"):
        t = board_text(p)
        print(p, None if t is None else (len(t), hashlib.sha256(t.encode()).hexdigest()[:12]))
    print("runtime equals bundle:", runtime_matches_bundle())


async def main():
    stage = sys.argv[1]
    if stage == "status":
        return stage_status()
    srv = serve_site()
    async with async_playwright() as pw:
        try:
            if stage == "uploads":
                await stage_uploads(pw, int(sys.argv[2]))
            elif stage == "wrongpin":
                await stage_wrongpin(pw)
            elif stage == "interrupt":
                await stage_interrupt(pw)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    asyncio.run(main())
