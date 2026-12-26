# mqtt.py - MQTT blocks (connect, publish, subscribe with handlers, last will).
#
# Connection and keep-alive live in _umqtt.py. The event pump calls poll() every few
# milliseconds: it reads waiting packets, keeps the connection alive and reconnects every
# 5 seconds after a failure (subscriptions are sent again). Incoming messages are queued per
# handler (at most 8) and delivered one by one by the handler's worker task.

import time
import _thread
from espbits import _sched, _trace, _umqtt, wifi

KEEPALIVE_S = 30
RETRY_MS = 5000
POLL_MS = 20
QUEUE_MAX = 8

_client = None
_cfg = None             # (host, port, client_id) once connect() was called
_will = None
_subs = []              # _Sub objects
_lock = _thread.allocate_lock()     # guards _client, the subscriptions and the packet stream
_last_try = 0
_last_poll = 0


class _Sub:
    """One on_message registration: topic filter, message queue and handler."""

    def __init__(self, topic, handler, index):
        self.topic = topic
        self.handler = handler
        self.queue = []
        self.key = ("mqtt", index)

    def run(self):
        """Handler task body: delivers all queued messages in order."""
        while self.queue:
            self.handler(self.queue.pop(0))


def matches(topic_filter, topic):
    """MQTT topic filter match with the wildcards + and #."""
    f = topic_filter.split("/")
    t = topic.split("/")
    for i, part in enumerate(f):
        if part == "#":
            return True
        if i >= len(t) or (part != "+" and part != t[i]):
            return False
    return len(f) == len(t)


def _on_packet(topic, payload):
    """Client callback: queues the message for every matching handler."""
    text = payload.decode()
    for s in _subs:
        if matches(s.topic, topic):
            if len(s.queue) < QUEUE_MAX:
                s.queue.append(text)
            _sched.fire(s.key)


def _open():
    """Connects to the broker and re-subscribes; returns True on success."""
    global _client
    host, port, client_id = _cfg
    client = _umqtt.Client(client_id, host, port, KEEPALIVE_S)
    if _will:
        client.set_last_will(*_will)
    client.callback = _on_packet
    try:
        client.connect()
        for s in _subs:
            client.subscribe(s.topic)
    except (OSError, _umqtt.MQTTException) as e:
        print("espbits: MQTT connect failed:", e)
        client.close()
        return False
    _client = client
    return True


def set_last_will(topic, message):
    """Sets the last will message (use before connect)."""
    global _will
    _will = (topic, message)


def connect(host, port, client_id):
    """Connects to the broker; returns True when connected. Retries by itself later."""
    global _cfg, _last_try
    _cfg = (host, int(port), client_id)
    _trace.rec("mqtt.connect", host, int(port), client_id)
    _sched.add_poller(poll)
    _sched.add_cleanup(disconnect)
    _last_try = time.ticks_ms()
    with _lock:
        _drop_connection(say_goodbye=True)
        return _open() if wifi.is_connected() else False


def is_connected():
    """True while the broker connection is open."""
    return _client is not None


def publish(topic, message):
    """Publishes a text message (dropped with a warning while disconnected)."""
    _trace.rec("mqtt.publish", topic, message)
    with _lock:
        if _client is None:
            print("espbits: MQTT not connected, message dropped")
            return
        try:
            _client.publish(topic, message)
        except OSError:
            _drop_connection()


def on_message(topic, handler):
    """Calls handler(message) for every message on the topic (also after reconnects)."""
    sub = _Sub(topic, handler, len(_subs))
    _sched.on(sub.key, sub.run)
    with _lock:
        _subs.append(sub)
        _sched.add_poller(poll)
        if _client is not None:
            try:
                _client.subscribe(topic)
            except OSError:
                _drop_connection()


def disconnect():
    """Closes the connection and stops reconnecting."""
    global _cfg
    with _lock:
        _cfg = None
        _drop_connection(say_goodbye=True)


def _drop_connection(say_goodbye=False):
    """Closes the connection (the lock is held by the caller); optionally sends DISCONNECT."""
    global _client
    if _client is not None:
        if say_goodbye:
            _client.disconnect()
        else:
            _client.close()
        _client = None


def poll():
    """Pump hook: reads packets, keeps alive, reconnects."""
    global _last_poll, _last_try
    now = time.ticks_ms()
    if time.ticks_diff(now, _last_poll) < POLL_MS or _cfg is None:
        return
    _last_poll = now
    with _lock:
        if _client is not None:
            try:
                _client.tick()
            except (OSError, _umqtt.MQTTException):
                _drop_connection()
        elif time.ticks_diff(now, _last_try) >= RETRY_MS and wifi.is_connected():
            _last_try = now
            _open()
