# devices_bench.py - bench for the device list and the upload to several boards (task 224), run ON the machine the boards are
# plugged into (see README.md for the setup). It drives the real built editor in Chromium, with `navigator.serial` replaced
# by a bridge to the real serial ports (pyserial): the managed browser policy of the first suite needs root, the bridge does not.
#
# Stages (python devices_bench.py <stage> ...):
#   enable   enable WiFi upload on every board over USB (runtime install + WiFi + broker), one board after the other
#   panel    open the Devices panel without USB, wait for all boards, screenshot, rename, select all, upload to all, check files
#   status   print what is on the boards (no secrets)
# Nothing secret reaches stdout, logs or screenshots: the WiFi data is read from the bench's wifi.conf, typed into the page and
# registered with hwlib.scrub; the access code and keys only live in the browser profile of the run (a temp context).
"""Device list bench."""
import asyncio
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
import config
import hwlib
from editor import serve_site
from playwright.async_api import async_playwright

# the three boards of the bench: editor board id, serial port (by-id independent), USB ids
BOARDS = [
    {"name": "Fox:bit", "board": "foxbit", "port": "/dev/ttyUSB0", "vid": 0x1A86, "pid": 0x7523, "title": "Fox:bit"},
    {"name": "iot:bit", "board": "iotbit", "port": "/dev/ttyACM4", "vid": 0x1A86, "pid": 0x55D4, "title": "iot:bit"},
    {"name": "Web:Bit", "board": "webbitv2", "port": "/dev/ttyACM0", "vid": 0x303A, "pid": 0x4001, "title": "Web-bit V2"},
]
OUT = os.path.join(config.BENCH_DIR, "dev224")
STATE = os.path.join(OUT, "state.json")          # profile + broker settings of the bench run (secrets: stays on the machine, 0600)
BROKER = {"url": "wss://broker.hivemq.com:8884/mqtt", "boardHost": "broker.hivemq.com", "boardPort": 1883, "user": "", "password": "", "root": "espblocks"}


# JS side of the serial bridge: a Web Serial port whose reads / writes go to Python functions.
BRIDGE_JS = """
(ports) => {
  const made = ports.map((info, i) => {
    let controller = null;
    const port = {
      readable: null, writable: null,
      getInfo: () => ({ usbVendorId: info.vid, usbProductId: info.pid }),
      open() {
        this.readable = new ReadableStream({ start(c) { controller = c; } });
        this.writable = new WritableStream({ write(chunk) { return window.__serialWrite(i, Array.from(chunk)); } });
        return window.__serialOpen(i);
      },
      close() { controller = null; return window.__serialClose(i); },
      setSignals(s) { return window.__serialSignals(i, !!s.dataTerminalReady, !!s.requestToSend); }
    };
    window["__rx" + i] = bytes => controller && controller.enqueue(new Uint8Array(bytes));
    return port;
  });
  Object.defineProperty(navigator, "serial", { value: { getPorts: async () => made, requestPort: async () => made[window.__pick || 0],
    addEventListener() {}, removeEventListener() {} }, configurable: true });
}
"""


# JS side of the Bluetooth bridge: a Web Bluetooth look-alike whose GATT work is done by Python (bleak) on the real adapter.
BLE_JS = """
() => {
  const listeners = {}; let notifyHandlers = [];
  const device = {
    name: "", id: "",
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    gatt: {
      connected: false,
      async connect() { await window.__bleConnect(); this.connected = true; return this; },
      disconnect() { this.connected = false; window.__bleDisconnect(); },
      async getPrimaryService() {
        return { async getCharacteristic(uuid) {
          if (uuid.endsWith("0001-5b1e-4b6b-9a52-6573706c6f61")) {
            return { async writeValueWithResponse(data) {
              const b = data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
              await window.__bleWrite(Array.from(b));
            } };
          }
          return { async startNotifications() { await window.__bleNotify(); }, addEventListener(type, fn) { notifyHandlers.push(fn); } };
        } };
      }
    }
  };
  window.__bleRx = bytes => { const u = new Uint8Array(bytes); const value = new DataView(u.buffer); notifyHandlers.forEach(fn => fn({ target: { value } })); };
  window.__bleLost = () => { device.gatt.connected = false; (listeners.gattserverdisconnected || []).forEach(fn => fn({})); };
  Object.defineProperty(navigator, "bluetooth", { value: { async requestDevice(opts) {
      const r = await window.__bleScan(); if (!r) { const e = new Error("User cancelled the requestDevice() chooser."); e.name = "NotFoundError"; throw e; }
      device.name = r.name; device.id = r.address; return device; } }, configurable: true });
}
"""


class BleBridge:
    """bleak behind the page's fake navigator.bluetooth (one board at a time)."""

    def __init__(self, loop):
        self.loop, self.client, self.address, self.page = loop, None, None, None

    async def attach(self, page):
        self.page = page
        for name, fn in (("__bleScan", self.scan), ("__bleConnect", self.connect), ("__bleDisconnect", self.disconnect),
                         ("__bleWrite", self.write), ("__bleNotify", self.notify)):
            await page.expose_function(name, fn)
        await page.add_init_script("(%s)()" % BLE_JS)

    async def scan(self):
        from bleak import BleakScanner
        found = await BleakScanner.discover(timeout=8.0, return_adv=True)
        for addr, (dev, adv) in found.items():
            if (adv.local_name or dev.name or "").startswith("ESPBlocks-"):
                self.address = addr
                return {"name": adv.local_name or dev.name, "address": addr}
        return None

    async def connect(self):
        from bleak import BleakClient
        self.client = BleakClient(self.address, disconnected_callback=lambda c: asyncio.ensure_future(self._lost()))
        await self.client.connect(timeout=20)

    async def _lost(self):
        try:
            await self.page.evaluate("window.__bleLost && window.__bleLost()")
        except Exception:
            pass

    async def disconnect(self):
        if self.client and self.client.is_connected:
            await self.client.disconnect()

    async def write(self, data):
        """The link is a byte stream: writes are cut to the ATT payload (BlueZ here does not negotiate a bigger MTU like Chrome)."""
        step = 20
        for i in range(0, len(data), step):
            self.nwrites = getattr(self, "nwrites", 0) + 1
            if os.environ.get("ESPB_HW_BLETRACE"):
                print("%.3f write #%d frame=%d piece=%d type=%02x" % (time.time() % 1000, self.nwrites, len(data), len(data[i:i + step]), data[2] if len(data) > 2 else 0), flush=True)
            try:
                await self.client.write_gatt_char("e5b10001-5b1e-4b6b-9a52-6573706c6f61", bytes(data[i:i + step]), response=True)
            except Exception as e:
                print("WRITE FAILED #%d (frame of %d bytes, offset %d, type %02x): %r" % (self.nwrites, len(data), i, data[2] if len(data) > 2 else 0, e), flush=True)
                raise

    async def notify(self):
        async def cb(_c, data):
            await self.page.evaluate("b => window.__bleRx(b)", list(data))
        await self.client.start_notify("e5b10002-5b1e-4b6b-9a52-6573706c6f61", cb)


class Bridge:
    """pyserial behind the page's fake navigator.serial."""

    def __init__(self, boards, loop):
        self.boards, self.loop, self.ser, self.reader = boards, loop, {}, {}
        self.t0 = time.time()

    async def attach(self, page):
        import serial
        self.serial = serial
        await page.expose_function("__serialOpen", self.open)
        await page.expose_function("__serialClose", self.close)
        await page.expose_function("__serialWrite", self.write)
        await page.expose_function("__serialSignals", self.signals)
        self.page = page
        await page.add_init_script("(%s)(%s)" % (BRIDGE_JS, json.dumps([{"vid": b["vid"], "pid": b["pid"]} for b in self.boards])))

    def _reopen(self, i):
        s = self.ser.get(i)
        if s is None or not s.is_open:
            self.ser[i] = self.serial.Serial(self.boards[i]["port"], 115200, timeout=0.05, dsrdtr=False, rtscts=False)
            self.ser[i].dtr, self.ser[i].rts = False, False
        return self.ser[i]

    async def open(self, i):
        for _ in range(20):                          # a native USB board needs a moment to come back after a reset
            try:
                self._reopen(i)
                break
            except Exception:
                await asyncio.sleep(0.5)
        else:
            raise Exception("Failed to open serial port")
        await asyncio.sleep(3.5)                     # opening a CH340 / CP210x port can pulse DTR / RTS: let the board finish booting
        self.reader[i] = asyncio.ensure_future(self._pump(i))

    async def _pump(self, i):
        """Reads the port in a thread and hands the bytes to the page."""
        s = self.ser[i]
        while s.is_open:
            try:
                data = await self.loop.run_in_executor(None, lambda: s.read(512))
            except Exception:
                break
            if data:
                self.trace("RX", data)
                try:
                    await self.page.evaluate("([i, b]) => window['__rx' + i] && window['__rx' + i](b)", [i, list(data)])
                except Exception:
                    break

    async def close(self, i):
        s = self.ser.get(i)
        if s and s.is_open:
            s.close()

    def trace(self, kind, data):
        """Debug trace of the first seconds of traffic (ESPB_HW_TRACE=1); never used for the WiFi stage."""
        if os.environ.get("ESPB_HW_TRACE"):
            print("  %6.2f %s %r" % (time.time() - self.t0, kind, hwlib.scrub(bytes(data).decode("latin1"))[:100]), flush=True)

    async def write(self, i, data):
        self.trace("TX", data)
        await self.loop.run_in_executor(None, lambda: self._reopen(i).write(bytes(data)))

    async def signals(self, i, dtr, rts):
        self.trace("SIG", ("dtr=%d rts=%d" % (dtr, rts)).encode())
        s = self._reopen(i)
        s.dtr, s.rts = dtr, rts

    def shutdown(self):
        for s in self.ser.values():
            if s.is_open:
                s.close()


async def auto_choose_ble(ctx, page):
    """Answers the browser's Bluetooth chooser over the DevTools protocol: the first device named ESPBlocks-* is selected.

    The chooser lists devices while the scan runs, so the prompt event arrives several times; it is answered as soon as a board is in it."""
    cdp = await ctx.new_cdp_session(page)
    await cdp.send("DeviceAccess.enable")

    chosen = set()

    async def choose(prompt_id, device_id):
        # a board selected the instant it appears fails to connect (the browser's scan has not settled): wait, like a person would
        await asyncio.sleep(3)
        await cdp.send("DeviceAccess.selectPrompt", {"id": prompt_id, "deviceId": device_id})

    def on_prompt(ev):
        for d in ev["devices"]:
            if d["name"].startswith(os.environ.get("ESPB_HW_BLENAME") or "ESPBlocks-") and ev["id"] not in chosen:
                chosen.add(ev["id"])
                asyncio.ensure_future(choose(ev["id"], d["id"]))
                return
    cdp.on("DeviceAccess.deviceRequestPrompted", on_prompt)


async def open_editor(pw, bridge_boards, board_id, storage, viewport=(1280, 800), ble=False, program='basic.showString("224")\n'):
    """A page with the editor, a new project and the serial bridge (None = no ports)."""
    # ble == "real": the browser's own Web Bluetooth (BlueZ), the chooser is answered over CDP; ble == True: the bleak bridge
    browser = await pw.chromium.launch(channel="chromium", args=["--enable-web-bluetooth", "--enable-experimental-web-platform-features"] if ble == "real" else [])
    ctx = await browser.new_context(viewport={"width": viewport[0], "height": viewport[1]})
    page = await ctx.new_page()
    page.errors = []
    page.on("console", lambda m: page.errors.append(hwlib.scrub(m.text)) if m.type == "error" and "unload" not in m.text else None)
    page.on("pageerror", lambda e: page.errors.append(hwlib.scrub("pageerror: %s" % e)) if "reading 'config'" not in str(e) else None)
    bridge = None
    if bridge_boards:
        bridge = Bridge(bridge_boards, asyncio.get_event_loop())
        await bridge.attach(page)
    if ble == "real":
        await auto_choose_ble(ctx, page)
        if os.environ.get("ESPB_HW_BLETRACE"):       # shows why a GATT call fails (the editor only prints a friendly text)
            await page.add_init_script("""(() => { const t0 = performance.now(); const wrap = (cls, names) => { if (!window[cls]) return; for (const n of names) {
                const f = window[cls].prototype[n]; window[cls].prototype[n] = async function (...a) { const len = a[0] && a[0].byteLength;
                  try { const r = await f.apply(this, a); console.error('BLE ' + cls + '.' + n + ' ok ' + (len === undefined ? '' : len + 'B ') + Math.round(performance.now() - t0) + 'ms'); return r; }
                  catch (e) { console.error('BLE ' + cls + '.' + n + ' FAILED ' + (len === undefined ? '' : len + 'B ') + Math.round(performance.now() - t0) + 'ms ' + e.name + ': ' + e.message); throw e; } }; } };
              wrap('BluetoothRemoteGATTServer', ['connect']); wrap('BluetoothRemoteGATTService', ['getCharacteristic']);
              wrap('BluetoothRemoteGATTCharacteristic', ['startNotifications', 'writeValueWithResponse']); })();""")
    elif ble:
        await BleBridge(asyncio.get_event_loop()).attach(page)
    storage = dict(storage, **{"espblocks.board": board_id})
    await page.add_init_script("try { const s = %s; for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {}" % json.dumps(storage))
    await page.goto("http://localhost:%d/index.html" % config.SITE_PORT, wait_until="networkidle")
    await page.wait_for_selector(".newprojectcard", timeout=60000)
    await page.locator(".newprojectcard").click()
    await page.wait_for_selector("#editortools", timeout=30000)
    await page.wait_for_timeout(2500)
    await page.locator(".javascript-menuitem").first.click()
    await page.wait_for_function("window.monaco && monaco.editor.getModels().some(m => /main\\.ts/.test(m.uri.toString()))")
    await page.evaluate("c => monaco.editor.getModels().find(m => /main\\.ts/.test(m.uri.toString())).setValue(c)", program)
    await page.wait_for_timeout(4000)
    return browser, page, bridge


async def header(page, selector):
    """Clicks a header control, through the Device menu when it is folded away."""
    c = page.locator(selector)
    await c.wait_for(state="attached", timeout=30000)
    for _ in range(8):
        await page.wait_for_timeout(200)
        try:
            if not await c.is_visible():
                await page.locator("#esp-header-menu-button").click(timeout=3000)
            await c.click(timeout=3000)
            return
        except Exception:
            pass
    raise Exception("header control not clickable: " + selector)


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except OSError:
        return None


def save_state(state):
    os.makedirs(OUT, exist_ok=True)
    fd = os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(state, f)


def storage_from(state, extra=None):
    """localStorage presets of a browser that already knows the access code and the broker."""
    s = {"espblocks.profile": state["profile"], "espblocks.mqtt": json.dumps(dict(BROKER, channel=state["channel"]))}
    s.update(extra or {})
    return s


async def stage_enable(pw, only=None):
    """Enables WiFi upload on each board over USB (the editor installs the current runtime and writes /mqtt.json)."""
    creds = hwlib.wifi_creds()
    if not creds:
        raise SystemExit("no wifi.conf on this machine")
    state = load_state()
    for b in BOARDS:
        if only and b["name"] not in only:
            continue
        t0 = time.time()
        storage = storage_from(state) if state else {}
        browser, page, bridge = await open_editor(pw, [b], b["board"], storage)
        try:
            if not state:                                  # first board: create the access code and a channel
                await header(page, "#esp-radio-button")
                await page.locator("#esp-radio-generate").click()
                await page.wait_for_timeout(500)
                await page.locator("#esp-radio-close").click()
                channel = "".join("0123456789abcdef"[x % 16] for x in os.urandom(4))
                state = {"channel": channel, "profile": await page.evaluate("localStorage.getItem('espblocks.profile')")}
                save_state(state)
                await page.evaluate("([k, v]) => localStorage.setItem(k, v)", ["espblocks.mqtt", json.dumps(dict(BROKER, channel=channel))])
            await header(page, "#esp-wifi-button")
            await page.locator("#esp-wifi-channel").fill(state["channel"])
            await page.locator("#esp-wifi-ssid").fill(creds[0])
            await page.locator("#esp-wifi-wpass").fill(creds[1])
            await page.locator("#esp-wifi-name").fill("Bench " + b["name"])
            await page.locator("#esp-wifi-enable").click()
            await page.wait_for_function("() => /Enabled\\./.test(document.querySelector('#esp-wifi-status').textContent) || document.querySelector('#esp-wifi-error').textContent", timeout=300000)
            err = await page.locator("#esp-wifi-error").text_content()
            status = await page.locator("#esp-wifi-status").text_content()
            print("ENABLE %-8s %5.1f s status=%r error=%r" % (b["name"], time.time() - t0, hwlib.scrub(status), hwlib.scrub(err)))
            print("   page errors:", page.errors[:3])
        finally:
            if bridge:
                bridge.shutdown()
            await browser.close()


async def stage_panel(pw, upload=True, shots=True):
    """Devices panel with real boards: merged entries, rename, restart, outdated warning, upload to all."""
    state = load_state()
    os.makedirs(os.path.join(OUT, "shots"), exist_ok=True)
    browser, page, bridge = await open_editor(pw, BOARDS, "foxbit", storage_from(state))
    try:
        await header(page, "#esp-devices-button")
        t0 = time.time()
        try:
            await page.wait_for_function("() => document.querySelectorAll('[id^=esp-dev-row-]').length >= 3", timeout=int(os.environ.get('ESPB_HW_WAIT', '120')) * 1000)
        except Exception:
            print("PANEL timeout; note=%r rows=%s errors=%s" % (hwlib.scrub(await page.locator("#esp-dev-note").text_content()),
                  await page.evaluate("document.querySelectorAll('[id^=esp-dev-row-]').length"), [hwlib.scrub(e)[:200] for e in page.errors]))
            await page.screenshot(path=os.path.join(OUT, "shots", "panel-timeout.png"))
        print("PANEL 3 rows after %.1f s" % (time.time() - t0))
        await page.wait_for_timeout(8000)
        rows = await page.evaluate("() => [...document.querySelectorAll('[id^=esp-dev-row-]')].map(r => r.id.slice(12) + ' | ' + r.innerText.replace(/\\n+/g, ' / '))")
        for r in rows:
            print("ROW", hwlib.scrub(r))
        if shots:
            await page.screenshot(path=os.path.join(OUT, "shots", "panel.png"))
        if "--actions" in sys.argv:                      # Console and Restart over WiFi on real boards
            mac = "6825ddf242fc"
            await page.locator("#esp-dev-console-" + mac).click()
            try:
                await page.wait_for_selector("#esp-console", timeout=90000)
                await page.wait_for_timeout(5000)
                print("CONSOLE ok:", repr(hwlib.scrub(await page.locator("#esp-console").text_content())[-160:]))
            except Exception as e:
                print("CONSOLE failed:", hwlib.scrub(str(e))[:200], "note=", hwlib.scrub(await page.locator("#esp-dev-note").text_content()))
            t0 = time.time()
            await page.locator("#esp-dev-restart-" + mac).click()
            await page.wait_for_timeout(3000)
            print("RESTART clicked, note=%r" % hwlib.scrub(await page.locator("#esp-dev-note").text_content()))
            seen_off = False
            while time.time() - t0 < 150:
                await page.locator("#esp-dev-refresh").click()
                await page.wait_for_timeout(6000)
                st = await page.locator("#esp-dev-status-" + mac).text_content()
                if "offline" in st:
                    seen_off = True
                if seen_off and "online" in st and "offline" not in st:
                    break
            print("RESTART offline seen=%s, back online after %.1f s" % (seen_off, time.time() - t0))
            await page.screenshot(path=os.path.join(OUT, "shots", "actions.png"))
            return
        if upload:
            only = [a[7:] for a in sys.argv if a.startswith("--only=")]
            if only:                                     # --only=<mac>[,<mac>]: select just these devices
                for mac in only[0].split(","):
                    await page.locator("#esp-dev-sel-" + mac).check()
            else:
                await page.locator("#esp-dev-all").click()
            await page.wait_for_timeout(300)
            t0 = time.time()
            await page.locator("#esp-dev-upload").click()
            # the boards are of three types: the editor asks once whether to upload anyway (the intended check of the device list)
            single = bool(only) and len(only[0].split(",")) == 1
            await page.wait_for_function("(single) => document.querySelector('#esp-confirm-yes, #esp-up-list') || (single && (window.__espNotices || []).length)", arg=single, timeout=180000)
            if await page.locator("#esp-confirm-yes").count():
                print("CONFIRM:", hwlib.scrub(await page.locator("#esp-confirm").inner_text()).replace("\n", " ")[:200])
                await page.screenshot(path=os.path.join(OUT, "shots", "confirm.png"))
                await page.locator("#esp-confirm-yes").click()
            if only and len(only[0].split(",")) == 1:      # a single device: Download goes there without a dialog, the result is a notice
                await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error|did not/i.test(n))", timeout=600000)
                print("SINGLE after %.1f s notices=%s" % (time.time() - t0, [hwlib.scrub(n)[:200] for n in await page.evaluate("window.__espNotices")]))
                return
            await page.wait_for_selector("#esp-up-list", timeout=180000)
            await page.wait_for_function("() => { const s = [...document.querySelectorAll('[id^=esp-up-status-]')]; return s.length >= 3 && s.every(e => /^(done|failed)/.test(e.textContent)); }", timeout=600000)
            print("UPLOAD all finished after %.1f s" % (time.time() - t0))
            print(hwlib.scrub(await page.locator("#esp-up-list").inner_text()))
            for pre in await page.locator("[id^=esp-up-log-]").all():
                print("LOG", (await pre.get_attribute("id"))[11:], hwlib.scrub(await pre.text_content()).replace("\n", " | ")[:600])
            print(hwlib.scrub(await page.locator("#esp-up-summary").inner_text()))
            if shots:
                await page.screenshot(path=os.path.join(OUT, "shots", "upload.png"))
        print("page log:\n" + "\n".join(e for e in page.errors if e.startswith("BLE")))
    finally:
        bridge.shutdown()
        await browser.close()


async def stage_usbmismatch(pw):
    """Review B1 on real boards: two boards that look equal to the browser (same USB ids, as two CH340 boards do) are learned as
    ports #0 and #1; then the port order is swapped, so list entry "Fox:bit" (#0) now points at the cable of the iot:bit. A Download to
    the Fox:bit entry must be refused without writing anything. Needs no WiFi."""
    fox, iot = dict(BOARDS[0]), dict(BOARDS[1])
    iot["vid"], iot["pid"] = fox["vid"], fox["pid"]
    os.makedirs(os.path.join(OUT, "shots"), exist_ok=True)
    # run 1: learn both ports
    browser, page, bridge = await open_editor(pw, [fox, iot], "foxbit", {})
    try:
        for pick in (0, 1):
            await page.evaluate("p => { window.__pick = p; }", pick)
            await page.evaluate("window.__espNotices = []")
            await page.locator(".download-button:visible").first.click()
            await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error/i.test(n))", timeout=400000)
            print("LEARN port #%d notices=%s" % (pick, [hwlib.scrub(n)[:120] for n in await page.evaluate("window.__espNotices")]))
            await page.evaluate("window.__espExt.disconnect()")
            await page.wait_for_timeout(3000)
        saved = await page.evaluate("localStorage.getItem('espblocks.devices.v1')")
        print("LEARNED rows:", [(d["id"], list(d["transports"])) for d in json.loads(saved)["devices"]], "usbMap:", json.loads(saved)["usbMap"])
    finally:
        bridge.shutdown()
        await browser.close()
    await asyncio.sleep(5)
    # run 2: the same two ports in the OTHER order: key #0 now leads to the iot:bit's cable
    before = None
    browser, page, bridge = await open_editor(pw, [iot, fox], "foxbit", {"espblocks.devices.v1": saved})
    try:
        await header(page, "#esp-devices-button")
        await page.wait_for_function("() => document.querySelectorAll('[id^=esp-dev-row-]').length >= 2", timeout=30000)
        await page.locator("#esp-dev-sel-" + fox_id()).check()
        await page.locator("#esp-dev-close").click()
        await page.evaluate("window.__espNotices = []")
        await page.locator(".download-button:visible").first.click()
        await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error|belongs|cannot tell/i.test(n)) || document.querySelector('#esp-confirm-yes')", timeout=400000)
        if await page.locator("#esp-confirm-yes").count():
            print("CONFIRM asked:", hwlib.scrub(await page.locator("#esp-confirm").inner_text())[:200].replace("\n", " "))
            await page.locator("#esp-confirm-no").click()
            await page.wait_for_timeout(2000)
        print("MISMATCH notices=%s" % [hwlib.scrub(n)[:260] for n in await page.evaluate("window.__espNotices")])
        await page.screenshot(path=os.path.join(OUT, "shots", "usbmismatch.png"))
    finally:
        bridge.shutdown()
        await browser.close()


def fox_id():
    return "88572150119c"


async def stage_ble(pw):
    """One Bluetooth-only upload on the Fox:bit: enable Bluetooth over USB (new PIN, kept in the browser), then Download over Bluetooth
    through the real plugin and bleak, then the same again as a device list target (HELLO id compared with the entry)."""
    fox = BOARDS[0]
    browser, page, bridge = await open_editor(pw, [fox], "foxbit", {}, ble=True)
    try:
        await header(page, "#esp-ble-button")
        await page.locator("#esp-ble-enable").click()
        await page.wait_for_function("() => document.querySelector('#esp-ble-error').textContent || /Enabled|enabled/.test(document.querySelector('#esp-ble-status').textContent)", timeout=300000)
        print("BLE enable: status=%r error=%r" % (await page.locator("#esp-ble-status").text_content(), await page.locator("#esp-ble-error").text_content()))
        await page.locator("#esp-ble-use").click()
        await page.locator("#esp-ble-close").click()
        await page.evaluate("window.__espExt.disconnect()")
        await page.wait_for_timeout(25000)                      # the board restarts and starts advertising
        for round_ in (1, 2):
            await page.evaluate("window.__espNotices = []")
            t0 = time.time()
            await page.locator(".download-button:visible").first.click()
            await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error/i.test(n))", timeout=400000)
            print("BLE upload %d after %.1f s: %s" % (round_, time.time() - t0, [hwlib.scrub(n)[:200] for n in await page.evaluate("window.__espNotices")]))
            if round_ == 1:
                rows = await page.evaluate("JSON.parse(localStorage.getItem('espblocks.devices.v1')).devices.map(d => [d.id, Object.keys(d.transports)])")
                print("BLE list rows:", rows)
                await header(page, "#esp-devices-button")
                await page.wait_for_selector("[id^=esp-dev-row-]")
                await page.locator("[id^=esp-dev-sel-]").first.check()
                await page.locator("#esp-dev-close").click()
                await page.wait_for_timeout(500)
    finally:
        if bridge:
            bridge.shutdown()
        await browser.close()


async def stage_bleup(pw, real=False):
    """Bluetooth upload to an already BLE-enabled Fox:bit with the PIN in $ESPB_HW_BLEPIN (bench PIN, never printed)."""
    storage = {"espblocks.ble.pending": os.environ["ESPB_HW_BLEPIN"], "espblocks.connection": "ble", "espblocks.ble.ESPBlocks-119C": os.environ["ESPB_HW_BLEPIN"]}
    browser, page, bridge = await open_editor(pw, None, "foxbit", storage, ble="real" if real else True)
    try:
        for round_ in (1, 2):
            await page.evaluate("window.__espNotices = []")
            t0 = time.time()
            await page.locator(".download-button:visible").first.click()
            await page.wait_for_function("() => (window.__espNotices || []).some(n => /uploaded|fail|could not|error/i.test(n))", timeout=400000)
            print("BLE upload %d after %.1f s: %s" % (round_, time.time() - t0, [hwlib.scrub(n)[:200] for n in await page.evaluate("window.__espNotices")]))
        if page.errors and os.environ.get("ESPB_HW_BLETRACE"):
            print("page log:\n" + "\n".join(e for e in page.errors if e.startswith("BLE")))
    finally:
        await browser.close()


async def main():
    stage = sys.argv[1]
    srv = serve_site()
    async with async_playwright() as pw:
        try:
            if stage == "enable":
                await stage_enable(pw, sys.argv[2:] or None)
            elif stage == "bleup":
                await stage_bleup(pw)
            elif stage == "blereal":
                await stage_bleup(pw, real=True)
            elif stage == "ble":
                await stage_ble(pw)
            elif stage == "usbmismatch":
                await stage_usbmismatch(pw)
            elif stage == "panel":
                await stage_panel(pw, upload="--no-upload" not in sys.argv)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    asyncio.run(main())
