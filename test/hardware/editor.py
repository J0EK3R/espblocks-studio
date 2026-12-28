# editor.py - drives the REAL built editor (built/packaged) in Chromium with Playwright, on the machine the board is
# plugged into. Web Serial is the browser's own (a managed browser policy lets this origin open exactly the board's
# USB serial chip without a chooser, see README.md); Web Bluetooth is the browser's own as well (chooser answered over CDP).
"""Playwright driver of the studio editor."""
import functools
import http.server
import threading
import time

from playwright.sync_api import sync_playwright

import config

DEFAULT_PROGRAM = 'basic.showString("Hi")\n'


class _Quiet(http.server.SimpleHTTPRequestHandler):
    """Static file handler without access log noise."""

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class _Server(http.server.ThreadingHTTPServer):
    """Allows an immediate restart on the same port (several editors run one after the other)."""
    allow_reuse_address = True


def serve_site():
    """Serves config.SITE_DIR on localhost:SITE_PORT in a thread; returns the server (call .shutdown())."""
    handler = functools.partial(_Quiet, directory=config.SITE_DIR)
    srv = _Server(("127.0.0.1", config.SITE_PORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class Editor:
    """One browser with one editor page."""

    def __init__(self, storage=None, args=(), serial_policy=True):
        self.storage = storage or {}
        self.errors = []
        self.server = serve_site()
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch(channel="chromium", args=list(args))
        self.ctx = self.browser.new_context(viewport={"width": 1280, "height": 800}, accept_downloads=True)
        self.page = None

    def open(self, program=DEFAULT_PROGRAM, board=config.BOARD_ID):
        """Opens the editor with a new project holding `program` (TypeScript text of the JavaScript tab)."""
        p = self.page = self.ctx.new_page()
        p.on("console", lambda m: self.errors.append(m.text) if m.type == "error" and "unload" not in m.text else None)
        p.on("pageerror", lambda e: self.errors.append("pageerror: %s" % e) if "reading 'config'" not in str(e) else None)
        storage = dict(self.storage)
        storage.setdefault("espblocks.board", board)
        import json
        p.add_init_script("try { const s = %s; for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {}" % json.dumps(storage))
        p.goto("http://localhost:%d/index.html" % config.SITE_PORT, wait_until="networkidle")
        p.wait_for_selector(".newprojectcard", timeout=60000)
        p.locator(".newprojectcard").click()
        p.wait_for_selector("#editortools", timeout=30000)
        p.wait_for_timeout(2500)
        p.locator(".javascript-menuitem").first.click()
        p.wait_for_function("window.monaco && monaco.editor.getModels().some(m => /main\\.ts/.test(m.uri.toString()))")
        self.set_program(program)
        return p

    def set_program(self, program):
        """Replaces the text of main.ts."""
        self.page.evaluate("c => monaco.editor.getModels().find(m => /main\\.ts/.test(m.uri.toString())).setValue(c)", program)
        self.page.wait_for_timeout(4000)

    def header(self, selector):
        """Clicks a header control, through the Device menu when it is folded away."""
        p = self.page
        c = p.locator(selector)
        c.wait_for(state="attached", timeout=30000)
        last = None
        for _ in range(8):
            p.wait_for_timeout(200)
            try:
                if not c.is_visible():
                    p.locator("#esp-header-menu-button").click(timeout=3000)
                c.click(timeout=3000)
                return
            except Exception as e:      # the header lays itself out while PXT renders
                last = e
        raise last

    def download(self):
        """Presses Download (the visible button)."""
        self.page.locator(".download-button:visible").first.click()

    def notices(self):
        return self.page.evaluate("window.__espNotices || []")

    def clear_notices(self):
        self.page.evaluate("window.__espNotices = []")

    def wait_notice(self, regex, timeout=120):
        """Waits until a notice matches the regular expression and returns the seconds waited (TimeoutError otherwise)."""
        t0 = time.time()
        self.page.wait_for_function("r => (window.__espNotices || []).some(n => new RegExp(r).test(n))", arg=regex, timeout=timeout * 1000)
        return time.time() - t0

    def console_text(self):
        loc = self.page.locator("#esp-console")
        return loc.text_content() if loc.count() else ""

    def wait_console(self, regex, timeout=60):
        self.page.wait_for_function("r => new RegExp(r).test((document.querySelector('#esp-console') || {}).textContent || '')", arg=regex, timeout=timeout * 1000)

    def close(self):
        try:
            self.browser.close()
        finally:
            self.pw.stop()
            self.server.shutdown()
            self.server.server_close()
