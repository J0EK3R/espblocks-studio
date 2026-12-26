# wifi.py - WiFi station, connection state and a small HTTP GET.
#
# The credentials come from the program text and stay in RAM only. After connect() the pump
# hook poll() re-issues the connect request every 5 seconds while the link is down
# (auto-reconnect). httpGet speaks plain HTTP/1.0 over a socket (no TLS) and returns at most
# 4096 characters of the body.

import time
from espbits import _sched, _trace

CONNECT_TIMEOUT_MS = 15000
RETRY_MS = 5000
MAX_BODY = 4096

_sta = None
_creds = None           # (ssid, password) while the program wants to be connected
_default = None         # (ssid, password) of the wireless upload service (/mqtt.json): used while the program has no WiFi of its own
_last_try = 0


def _station():
    """Returns the station interface (created and activated on first use)."""
    global _sta
    if _sta is None:
        import network
        sta = network.WLAN(network.STA_IF)
        sta.active(True)
        _sta = sta
    return _sta


def connect(ssid, password):
    """Connects and waits up to 15 seconds; returns True when connected."""
    global _creds, _last_try
    _trace.rec("wifi.connect", ssid)
    sta = _station()
    _creds = (ssid, password)
    _last_try = time.ticks_ms()
    _sched.add_poller(poll)
    sta.connect(ssid, password)
    end = time.ticks_add(time.ticks_ms(), CONNECT_TIMEOUT_MS)
    while not sta.isconnected() and time.ticks_diff(end, time.ticks_ms()) > 0:
        _sched.pause(100)
    return sta.isconnected()


def set_default(ssid, password):
    """The upload service's network. A program's own connect() wins; disconnect() falls back to this one."""
    global _default
    _default = (ssid, password)
    _sched.add_poller(poll)
    _station()


def ensure_default():
    """Upload service step: asks for the default network when nothing else is wanted and the link is down (every 5 s)."""
    if _default is not None and _creds is None:
        poll()


def is_connected():
    """True while the station has an IP address."""
    return _sta is not None and _sta.isconnected()


def ip_address():
    """IP address as text, "" when not connected."""
    return _sta.ifconfig()[0] if is_connected() else ""


def rssi():
    """Signal strength in dBm, 0 when not connected."""
    if not is_connected():
        return 0
    try:
        return int(_sta.status("rssi"))
    except (OSError, ValueError):
        return 0


def disconnect():
    """Disconnects and stops the program's reconnect; the upload service's default network is joined again by poll()."""
    global _creds
    _creds = None
    if _sta is not None:
        _sta.disconnect()


def poll():
    """Pump hook: asks for a new connection every 5 seconds while the link is down."""
    global _last_try
    wanted = _creds or _default
    if wanted is None or _sta is None or _sta.isconnected():
        return
    now = time.ticks_ms()
    if time.ticks_diff(now, _last_try) >= RETRY_MS:
        _last_try = now
        try:
            _sta.connect(*wanted)
        except OSError:
            pass


def _split_url(url):
    """Splits http://host[:port]/path into (host, port, path)."""
    if not url.startswith("http://"):
        raise ValueError("only http:// addresses are supported")
    rest = url[7:]
    host, _, path = rest.partition("/")
    host, _, port = host.partition(":")
    return host, int(port) if port else 80, "/" + path


def _open_socket(host, port):
    """Opens a TCP connection with a 5 second timeout."""
    import socket
    sock = socket.socket()
    sock.settimeout(5)
    sock.connect(socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1])
    return sock


def http_get(url):
    """Downloads a page; returns the body text or "" on any failure."""
    _trace.rec("wifi.http_get", url)
    if not is_connected():
        return ""
    host, port, path = _split_url(url)
    try:
        sock = _open_socket(host, port)
    except OSError:
        return ""
    try:
        sock.send(("GET %s HTTP/1.0\r\nHost: %s\r\nConnection: close\r\n\r\n" % (path, host)).encode())
        data = b""
        while len(data) < MAX_BODY + 2048:
            chunk = sock.recv(512)
            if not chunk:
                break
            data += chunk
    except OSError:
        return ""
    finally:
        sock.close()
    body = data.split(b"\r\n\r\n", 1)[-1]
    try:
        return body[:MAX_BODY].decode()
    except ValueError:      # a multi-byte character was cut at the size limit
        return ""
