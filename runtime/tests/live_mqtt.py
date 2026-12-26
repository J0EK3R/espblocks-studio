# live_mqtt.py - manual check of the runtime's MQTT client against a REAL broker.
#
# Usage (MicroPython unix port or CPython):
#   MICROPYPATH=runtime:runtime/tests/fakes:runtime/tests micropython runtime/tests/live_mqtt.py [host] [port]
# Only WiFi is faked (the PC is already online); sockets and the MQTT protocol are real.
# Publishes to a private topic below espblocks/test/ and waits for the message to come back.

import sys
import time
import support

host = sys.argv[1] if len(sys.argv) > 1 else "mosquitto.fritz.box"
port = int(sys.argv[2]) if len(sys.argv) > 2 else 1883

support.fresh()
from espbits import api, wifi, mqtt, _sched

topic = "espblocks/test/%d/echo" % (time.ticks_ms() % 100000)
got = []
wifi.connect("fake", "fake")
mqtt.on_message("espblocks/test/+/echo", lambda message: got.append(message))
assert mqtt.connect(host, port, "espblocks-live-%d" % (time.ticks_ms() % 100000)), "connect failed"
mqtt.publish(topic, "hello from espbits")
end = time.ticks_add(time.ticks_ms(), 3000)
while not got and time.ticks_diff(end, time.ticks_ms()) > 0:
    mqtt.poll()
    time.sleep_ms(10)
_sched.stop()
print("received:", got)
assert got == ["hello from espbits"], "no echo from the broker"
print("live MQTT test OK against %s:%d" % (host, port))
