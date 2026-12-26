# fake_mqtt_broker.py - in-memory MQTT 3.1.1 broker with several clients (tests of the MQTT upload transport).
#
# Supports CONNECT (user / password check, will with retain), SUBSCRIBE with + and # wildcards, PUBLISH QoS 0 with
# retained messages, PINGREQ, DISCONNECT and abrupt loss (publishes the will). `Broker.transport()` returns an object
# for _umqtt.Client (send / recv / readable / close); `Broker.inject()` plays a second client (the "editor").


def _varint(n):
    out = bytearray()
    while True:
        b = n % 128
        n //= 128
        out.append(b | 0x80 if n else b)
        if not n:
            return bytes(out)


def _utf8(data):
    data = data.encode() if isinstance(data, str) else bytes(data)
    return bytes((len(data) >> 8, len(data) & 255)) + data


def matches(flt, topic):
    """MQTT topic filter match with + and #."""
    f, t = flt.split("/"), topic.split("/")
    for i, part in enumerate(f):
        if part == "#":
            return True
        if i >= len(t) or (part != "+" and part != t[i]):
            return False
    return len(f) == len(t)


class Conn:
    """One client connection: parser state, subscriptions, will, outgoing bytes."""

    def __init__(self, broker):
        self.broker = broker
        self.inbuf = b""
        self.out = b""
        self.subs = []
        self.will = None
        self.connected = False
        self.closed = False
        self.client_id = ""

    # transport interface used by _umqtt.Client
    def send(self, data):
        if self.closed:
            raise OSError("closed")
        self.inbuf += bytes(data)
        self._parse()

    def recv(self, n):
        out, self.out = self.out[:n], self.out[n:]
        return out

    def readable(self):
        return len(self.out) > 0 or self.closed          # a closed TCP connection is readable (recv returns b"")

    def close(self):
        self.broker.lost(self)

    def _parse(self):
        while len(self.inbuf) >= 2:
            n, shift, i = 0, 0, 1
            while True:
                if i >= len(self.inbuf):
                    return
                b = self.inbuf[i]
                n |= (b & 0x7F) << shift
                i += 1
                if not b & 0x80:
                    break
                shift += 7
            if len(self.inbuf) < i + n:
                return
            head, body = self.inbuf[0], self.inbuf[i:i + n]
            self.inbuf = self.inbuf[i + n:]
            self.broker.packet(self, head, body)

    def deliver(self, topic, payload, retain=False):
        body = _utf8(topic) + payload
        self.out += bytes((0x30 | (1 if retain else 0),)) + _varint(len(body)) + body


class Broker:
    """The broker: connections, retained messages, a log of every PUBLISH."""

    def __init__(self, users=None):
        self.conns = []
        self.retained = {}
        self.users = users               # None = anonymous, else {user: password}
        self.deny = []                   # subscription filters that get the SUBACK code 0x80 (ACL)
        self.log = []                    # (client_id, topic, payload, retain)
        self.hooks = []                  # callables (topic, payload) for the editor side of tests

    def transport(self, *_args):
        """A new client connection (the factory signature of _umqtt.Client is (host, port))."""
        c = Conn(self)
        self.conns.append(c)
        return c

    def packet(self, c, head, body):
        kind = head & 0xF0
        if kind == 0x10:
            self._connect(c, body)
        elif kind == 0x80:                                     # SUBSCRIBE
            pid, pos = body[:2], 2
            granted = b""
            while pos < len(body):
                n = (body[pos] << 8) | body[pos + 1]
                flt = body[pos + 2:pos + 2 + n].decode()
                pos += 3 + n
                if flt in self.deny:
                    granted += b"\x80"
                    continue
                c.subs.append(flt)
                granted += b"\x00"
                for t, (payload, _) in list(self.retained.items()):
                    if matches(flt, t):
                        c.deliver(t, payload, True)
            c.out += b"\x90" + _varint(2 + len(granted)) + pid + granted
        elif kind == 0x30:
            n = (body[0] << 8) | body[1]
            self.publish(c.client_id, body[2:2 + n].decode(), bytes(body[2 + n:]), bool(head & 1))
        elif kind == 0xC0:
            c.out += b"\xd0\x00"
        elif kind == 0xE0:
            c.will = None
            c.closed = True
            self.conns.remove(c)

    def _connect(self, c, body):
        n = (body[0] << 8) | body[1]
        pos = 2 + n + 1                                         # protocol name, level
        flags = body[pos]
        pos += 3                                                # flags, keepalive
        def take():
            nonlocal pos
            ln = (body[pos] << 8) | body[pos + 1]
            v = bytes(body[pos + 2:pos + 2 + ln])
            pos += 2 + ln
            return v
        c.client_id = take().decode()
        if flags & 0x04:
            topic, msg = take().decode(), take()
            c.will = (topic, msg, bool(flags & 0x20))
        user = take().decode() if flags & 0x80 else None
        password = take().decode() if flags & 0x40 else None
        if self.users is not None and (user is None or self.users.get(user) != password):
            c.out += b"\x20\x02\x00\x05"
            return
        c.connected = True
        c.out += b"\x20\x02\x00\x00"

    def publish(self, who, topic, payload, retain=False):
        """Routes a message to every matching subscription (and keeps it when retained)."""
        self.log.append((who, topic, payload, retain))
        if retain:
            if payload:
                self.retained[topic] = (payload, True)
            else:
                self.retained.pop(topic, None)
        for c in self.conns:
            if any(matches(f, topic) for f in c.subs):
                c.deliver(topic, payload)
        for h in self.hooks:
            h(topic, payload)

    def lost(self, c):
        """Abrupt loss of a connection: the will goes out."""
        if c in self.conns:
            self.conns.remove(c)
        c.closed = True
        if c.will:
            self.publish(c.client_id, c.will[0], c.will[1], c.will[2])
            c.will = None

    def kill_all(self):
        """The broker dies / restarts: every connection breaks (no wills: the broker itself is gone)."""
        for c in list(self.conns):
            c.closed = True
            c.will = None
        self.conns = []

    def inject(self, topic, payload, retain=False):
        """A message from some other client (the editor)."""
        self.publish("editor", topic, payload, retain)
