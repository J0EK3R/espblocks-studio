# fake_broker.py - in-memory MQTT broker transport for the conformance runs.
#
# It answers CONNECT with CONNACK, remembers SUBSCRIBE topics (exact match only) and echoes every
# PUBLISH on a subscribed topic back to the client, which is how the simulator loops messages.


class LoopbackBroker:
    """Transport object (send/recv/readable/close) backed by a tiny broker."""

    def __init__(self):
        self.incoming = b""
        self.topics = []

    def send(self, data):
        data = bytes(data)
        kind = data[0] & 0xF0
        if kind == 0x10:
            self.incoming += b"\x20\x02\x00\x00"                      # CONNACK accepted
        elif kind == 0x80:                                            # SUBSCRIBE: pid, topic, qos
            topic_len = (data[4] << 8) | data[5]
            self.topics.append(data[6:6 + topic_len])
            self.incoming += b"\x90\x03" + data[2:4] + b"\x00"        # SUBACK
        elif kind == 0x30:                                            # PUBLISH: echo when subscribed
            topic_len = (data[2] << 8) | data[3]
            if data[4:4 + topic_len] in self.topics:
                self.incoming += data

    def recv(self, n):
        out, self.incoming = self.incoming[:n], self.incoming[n:]
        return out

    def readable(self):
        return len(self.incoming) > 0

    def close(self):
        pass
