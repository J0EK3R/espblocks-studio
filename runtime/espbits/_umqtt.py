# _umqtt.py - minimal MQTT 3.1.1 client (QoS 0 publish/subscribe, retained publish and will, user/password, keep-alive).
#
# Own implementation (about 150 lines instead of a bundled third-party library), written
# against the MQTT 3.1.1 specification. It talks to a "transport" object with
#   send(data), recv(n) -> bytes (b"" = closed), readable() -> bool (data waiting), close()
# so the tests can drive it with a fake and the board uses SocketTransport below.

import time

CONNECT = 0x10
CONNACK = 0x20
PUBLISH = 0x30
PUBACK = 0x40
SUBSCRIBE = 0x82
SUBACK = 0x90
PINGREQ = 0xC0
PINGRESP = 0xD0
DISCONNECT = 0xE0
MAX_MESSAGE = 8192      # bigger incoming messages are skipped (RAM)


class MQTTException(Exception):
    """Protocol error or refused connection."""


class SocketTransport:
    """Real TCP transport (MicroPython / CPython sockets)."""

    def __init__(self, host, port, timeout_s=3):
        import socket
        import select
        info = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1]
        self.sock = socket.socket()
        self.sock.settimeout(timeout_s)
        self.sock.connect(info)
        self.poller = select.poll()
        self.poller.register(self.sock, select.POLLIN)

    def send(self, data):
        """Sends all bytes."""
        view = memoryview(data)
        while len(view):
            n = self.sock.send(view)
            view = view[n:]

    def recv(self, n):
        """Reads up to n bytes (blocks up to the timeout)."""
        return self.sock.recv(n)

    def readable(self):
        """True when data can be read without blocking."""
        return bool(self.poller.poll(0))

    def close(self):
        """Closes the socket."""
        self.sock.close()


def _varint(n):
    """Encodes the MQTT remaining length."""
    out = bytearray()
    while True:
        byte = n % 128
        n //= 128
        out.append(byte | 0x80 if n else byte)
        if not n:
            return bytes(out)


def _utf8(text):
    """Length-prefixed UTF-8 string."""
    data = text.encode() if isinstance(text, str) else bytes(text)
    return bytes((len(data) >> 8, len(data) & 255)) + data


class Client:
    """MQTT client for one broker connection (not thread safe: the caller locks)."""

    def __init__(self, client_id, host, port=1883, keepalive=60, transport_factory=None, user=None, password=None,
                 max_message=MAX_MESSAGE):
        self.client_id = client_id
        self.user = user
        self.password = password
        self.max_message = max_message             # larger incoming messages are skipped
        self.host = host
        self.port = port
        self.keepalive = keepalive
        self.factory = transport_factory or (lambda h, p: SocketTransport(h, p))
        self.callback = None
        self.will = None
        self.t = None
        self.pid = 0
        self.last_tx = 0
        self.last_rx = 0
        self.sub_refused = False          # set when a SUBACK says 0x80 (the broker's ACL denies the subscription)

    def set_last_will(self, topic, message, retain=False):
        """Message the broker publishes when the connection dies (retained on request); call before connect()."""
        self.will = (topic, message, retain)

    def _send(self, data):
        """Sends a packet and remembers when (for the keep-alive)."""
        self.t.send(data)
        self.last_tx = time.ticks_ms()

    def _recv_exact(self, n):
        """Reads exactly n bytes; raises OSError when the broker closed the connection."""
        out = b""
        while len(out) < n:
            chunk = self.t.recv(n - len(out))
            if not chunk:
                raise OSError("connection closed")
            out += chunk
        return out

    def connect(self):
        """Opens the connection (clean session) and waits for the CONNACK."""
        self.t = self.factory(self.host, self.port)
        flags = 0x02                                    # clean session
        payload = _utf8(self.client_id)
        if self.will:
            flags |= 0x04 | (0x20 if self.will[2] else 0)   # will flag, QoS 0, retain as asked
            payload += _utf8(self.will[0]) + _utf8(self.will[1])
        if self.user is not None:
            flags |= 0x80
            payload += _utf8(self.user)
            if self.password is not None:
                flags |= 0x40
                payload += _utf8(self.password)
        body = _utf8("MQTT") + bytes((4, flags, self.keepalive >> 8, self.keepalive & 255)) + payload
        self._send(bytes((CONNECT,)) + _varint(len(body)) + body)
        self.last_rx = time.ticks_ms()
        resp = self._recv_exact(4)
        if resp[0] != CONNACK or resp[1] != 2:
            raise MQTTException("unexpected reply to CONNECT")
        if resp[3] != 0:
            raise MQTTException("broker refused the connection (code %d)" % resp[3])

    def disconnect(self):
        """Says goodbye (no last will) and closes the transport."""
        if self.t is not None:
            try:
                self.t.send(bytes((DISCONNECT, 0)))
            except OSError:
                pass
            self.close()

    def close(self):
        """Closes the transport without a DISCONNECT packet."""
        if self.t is not None:
            try:
                self.t.close()
            except OSError:
                pass
            self.t = None

    def publish(self, topic, message, retain=False):
        """Publishes a message with QoS 0 (retained on request: the broker keeps it for later subscribers)."""
        body = _utf8(topic) + (message.encode() if isinstance(message, str) else bytes(message))
        self._send(bytes((PUBLISH | (1 if retain else 0),)) + _varint(len(body)) + body)

    def subscribe(self, topic):
        """Subscribes to a topic filter with QoS 0 (the SUBACK is read by check_msg)."""
        self.pid = (self.pid % 65535) + 1
        body = bytes((self.pid >> 8, self.pid & 255)) + _utf8(topic) + b"\x00"
        self._send(bytes((SUBSCRIBE,)) + _varint(len(body)) + body)

    def _read_length(self):
        """Reads the remaining length varint of the current packet."""
        n = 0
        shift = 0
        while True:
            byte = self._recv_exact(1)[0]
            n |= (byte & 0x7F) << shift
            if not byte & 0x80:
                return n
            shift += 7

    def check_msg(self):
        """Handles ONE incoming packet if data is waiting; returns True when one was read."""
        if not self.t.readable():
            return False
        header = self._recv_exact(1)[0]
        length = self._read_length()
        self.last_rx = time.ticks_ms()
        if header & 0xF0 == PUBLISH:
            self._on_publish(header, length)
        elif header & 0xF0 == SUBACK and length:
            if self._recv_exact(length)[-1] == 0x80:
                self.sub_refused = True
        elif length:
            self._recv_exact(length)      # PINGRESP, ...: nothing to do
        return True

    def _on_publish(self, header, length):
        """Reads a PUBLISH and calls the callback (oversized messages are skipped)."""
        data = self._recv_exact(length) if length <= self.max_message else None
        if data is None:
            self._skip(length)
            return
        topic_len = (data[0] << 8) | data[1]
        topic = data[2:2 + topic_len].decode()
        pos = 2 + topic_len
        if (header >> 1) & 3:           # QoS 1: a packet id follows, acknowledge it
            self._send(bytes((PUBACK, 2)) + data[pos:pos + 2])
            pos += 2
        if self.callback:
            self.callback(topic, data[pos:])

    def _skip(self, length):
        """Discards length bytes."""
        while length > 0:
            length -= len(self._recv_exact(min(length, 256)))

    def tick(self):
        """Keep-alive: handles waiting packets and sends a PINGREQ when the line was idle."""
        for _ in range(4):
            if not self.check_msg():
                break
        if time.ticks_diff(time.ticks_ms(), self.last_tx) > self.keepalive * 500:
            self._send(bytes((PINGREQ, 0)))
        if time.ticks_diff(time.ticks_ms(), self.last_rx) > self.keepalive * 1500:
            raise OSError("broker does not answer")
