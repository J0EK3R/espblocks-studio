# _wifiup.py - MQTT relay transport of the wireless upload (docs/mqtt-upload.md, docs/broker-setup.md).
#
# The browser (wss) and the board (plain TCP) both talk to one MQTT broker; the broker only relays secure channel
# envelopes (_seccha.py), so it can neither read nor change an upload. Topics `<root>/<channel>/<bid>/<leaf>`:
#   hello  board -> all, RETAINED: {"online":true,"body":hex,"tag":hex} (authenticated presence); the last will turns it
#          into {"online":false}. Republished on every (re)connect and every 5 minutes.
#   req    host -> board: handshake and DATA envelopes (the board subscribes only to this topic)
#   res    board -> host: handshake answers, DATA envelopes (one ordered stream, console output included)
# Configuration /mqtt.json (written over USB by the editor; the upload protocol cannot touch it):
#   {"enabled":true,"board":"iotbit","name":"Desk 3","ssid":"...","password":"...","host":"192.168.0.5","port":1883,
#    "user":"","pass":"","root":"espblocks","channel":"1a2b3c4d","key":"<hex master key>"}
# The service is a state machine driven by step() of the framework's service thread: WIFI (join the default network,
# retry every 5 s) -> BROKER (connect with back-off 5 s doubling to 60 s) -> RUN. Losing WiFi or the broker ends the session
# (the half written .part file is dropped by Session.disconnect) and starts over. Nothing here may stop the user's program.

import gc
import machine

from espbits import _seccha, _umqtt, _xport, wifi

MAX_FRAME = 600                 # whole protocol frame per MQTT message (envelope: + 22 bytes)
WINDOW = 8                      # DATA frames per acknowledge
MAX_MESSAGE = 2048              # largest incoming MQTT message this client accepts
KEEPALIVE_S = 30
CONNECT_TIMEOUT_S = 2           # TCP connect timeout: the shared service thread is blocked this long per attempt
WIFI_RETRY_MS = 5000
BACKOFF_MIN_MS = 5000
BACKOFF_MAX_MS = 60000
PRESENCE_MS = 300000            # retained presence is refreshed every 5 minutes
WIFI_MIN_FREE = 30000           # heap the WiFi driver and the client need; below this the service stays off (docs/decisions.md D6)

ST_WIFI, ST_BROKER, ST_RUN = 0, 1, 2

# indirections the tests replace (the transport factory of the MQTT client: None = real TCP socket)
_factory = None


def _tcp(host, port):
    """TCP connection to the broker with the short connect timeout."""
    return _umqtt.SocketTransport(host, port, CONNECT_TIMEOUT_S)


def _mem_free():
    """Free heap after a collection."""
    gc.collect()
    return gc.mem_free()


def _ticks_diff(a, b):
    """a - b on the wrapping 30 bit millisecond clock."""
    return ((a - b + 0x20000000) & 0x3FFFFFFF) - 0x20000000


def board_id():
    """Board id = 12 lower case hex digits of the chip's MAC address (also the topic part)."""
    return "".join("%02x" % b for b in machine.unique_id())


class MqttTransport(_xport.Transport):
    """Upload sessions over MQTT: presence, handshake and protocol frames as messages."""

    name = "mqtt"
    max_frame = MAX_FRAME
    trusted = True                        # the secure channel authenticates the host
    window = WINDOW

    def __init__(self, cfg):
        self.cfg = cfg
        self.master = bytes(int(cfg["key"][i:i + 2], 16) for i in range(0, 64, 2))
        self.board = cfg.get("board", "iotbit")
        self.cfg_name = cfg.get("name", "")
        self.bid = board_id()
        base = "%s/%s/%s/" % (cfg.get("root", "espblocks"), cfg["channel"], self.bid)
        self.t_hello, self.t_req, self.t_res = base + "hello", base + "req", base + "res"
        self.state = ST_WIFI
        self.client = None
        self.channel = None
        self.host = None
        self.retry_at = 0
        self.backoff = BACKOFF_MIN_MS
        self.presence_at = 0
        self.mem_warned = False
        self.wifi_up = False             # wifi.set_default() was called (the WiFi driver is running)

    def start(self, host):
        """Creates the secure channel and asks for the upload network (the connection itself is made by step())."""
        self.host = host
        if not self.cfg_name:
            self.cfg_name = "ESPBlocks-" + self.bid[-4:].upper()
        ch = self.channel = _seccha.BoardChannel(self.master, self.bid, self._send_res)
        ch.on_open = host.session.connect
        ch.on_close = host.session.disconnect
        ch.on_stream = host.session.feed

    # ---- framework interface ----
    def connected(self):
        """True while a host session is established."""
        return self.channel is not None and self.channel.established

    def send_stream(self, data):
        """One protocol frame to the host (one message)."""
        return self.channel is not None and self.channel.send_stream(data)

    def stop(self):
        """Closes the broker connection."""
        self._drop()

    def step(self, now):
        """One service round (never blocks longer than a TCP connect)."""
        if self.state == ST_WIFI:
            if not self.wifi_up and not self._start_wifi(now):
                return
            wifi.ensure_default()
            if wifi.is_connected():
                self.state, self.retry_at = ST_BROKER, now
            return
        if not wifi.is_connected():
            self._drop()
            self.state = ST_WIFI
            return
        if self.state == ST_BROKER:
            # the connect attempt blocks the shared service thread: not while BLE / ESP-NOW has a session
            if _ticks_diff(now, self.retry_at) >= 0 and not _xport.busy_elsewhere(self):
                self._connect(now)
            return
        self._run(now)

    # ---- states ----
    def _start_wifi(self, now):
        """Brings the WiFi driver up unless the heap is too small (checked BEFORE the driver takes its share)."""
        if _ticks_diff(now, self.retry_at) < 0:
            return False
        if _mem_free() < WIFI_MIN_FREE:
            if not self.mem_warned:
                self.mem_warned = True
                print("espbits: mqtt upload waits: low memory")
            self.retry_at = (now + BACKOFF_MAX_MS) & 0x3FFFFFFF
            return False
        wifi.set_default(self.cfg["ssid"], self.cfg.get("password", ""))
        self.wifi_up = True
        return True

    def _connect(self, now):
        """BROKER state: connect, subscribe, publish the presence. Failure: back off."""
        if _mem_free() < WIFI_MIN_FREE:
            if not self.mem_warned:
                self.mem_warned = True
                print("espbits: mqtt upload waits: low memory")
            self.retry_at = (now + BACKOFF_MAX_MS) & 0x3FFFFFFF
            return
        c = _umqtt.Client("espblocks-" + self.bid, self.cfg["host"], int(self.cfg.get("port", 1883)), KEEPALIVE_S,
                          user=self.cfg.get("user") or None, password=self.cfg.get("pass") or None, max_message=MAX_MESSAGE, transport_factory=_factory or _tcp)
        c.set_last_will(self.t_hello, '{"online":false}', True)
        c.callback = self._on_message
        try:
            c.connect()
            c.subscribe(self.t_req)
        except Exception as e:                # OSError, MQTTException, DNS errors
            c.close()
            self.retry_at = (now + self.backoff) & 0x3FFFFFFF
            self.backoff = min(self.backoff * 2, BACKOFF_MAX_MS)
            print("espbits: mqtt broker: %s" % e)
            return
        self.client = c
        self.backoff = BACKOFF_MIN_MS
        self.state = ST_RUN
        self._presence(now)

    def _run(self, now):
        """RUN state: messages, keep-alive, timeouts, presence, console. Any error ends the session and reconnects."""
        try:
            self.client.tick()
            if self.client.sub_refused:
                raise OSError("the broker refused the subscription to %s (check the ACL)" % self.t_req)
            self.channel.poll()
            self.host.session.poll()
            _xport.drain_console(self, self.host)
            if _ticks_diff(now, self.presence_at) >= PRESENCE_MS:
                self._presence(now)
        except Exception as e:
            print("espbits: mqtt link lost: %s" % e)
            self._drop()
            self.state, self.retry_at = ST_BROKER, (now + BACKOFF_MIN_MS) & 0x3FFFFFFF

    def _drop(self):
        """Ends the session (aborts a half written file) and closes the broker connection."""
        if self.channel is not None:
            self.channel.close()
        if self.client is not None:
            self.client.close()
            self.client = None

    # ---- messages ----
    def _presence(self, now):
        """Retained, authenticated presence."""
        body = _seccha.beacon_body(self.board, self.cfg_name, self.host.hooks.runtime_version(), 0)
        tag = _seccha.beacon_tag(self.master, self.bid, body)
        self.client.publish(self.t_hello, '{"online":true,"body":"%s","tag":"%s"}' % (_hex(body), _hex(tag)), True)
        self.presence_at = now

    def _send_res(self, envelope):
        """Secure channel -> the host."""
        if self.client is not None:
            self.client.publish(self.t_res, envelope)

    def _on_message(self, topic, payload):
        """A message on the req topic goes to the secure channel; the answer goes to res."""
        if topic == self.t_req:
            self.channel.receive(bytes(payload), self._send_res)


def _hex(data):
    """Lower case hex text."""
    return "".join("%02x" % b for b in data)


def create(cfg, root=""):
    """Transport factory: None when /mqtt.json is incomplete."""
    key = cfg.get("key", "")
    if len(key) != 64 or not cfg.get("ssid") or not cfg.get("host") or not cfg.get("channel"):
        return None
    try:
        int(key, 16)
    except ValueError:
        return None
    for part in (cfg.get("root", "espblocks"), cfg["channel"]):
        if not part or "/" in part or "#" in part or "+" in part:
            return None
    return MqttTransport(cfg)
