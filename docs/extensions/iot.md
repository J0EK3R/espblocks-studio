# WiFi and MQTT extension (`iot`)

Connect the board to a WiFi network, fetch a web page and send / receive MQTT messages. Two categories: **WiFi** (blue) and **MQTT** (purple).

**Boards:** all four (2.4 GHz WiFi). Analog reads on ADC2 pins stop working while WiFi is on; the runtime then stops the program with
a message naming the pin.

## Blocks

| Block | What it does |
| --- | --- |
| `connect to WiFi ssid password` | waits up to 15 s, true on success; the board reconnects by itself later |
| `WiFi connected`, `WiFi IP address`, `WiFi signal strength` | status, address, dBm (about -30 very good, -90 very weak) |
| `HTTP get url` | plain HTTP (no HTTPS), at most 4096 characters, "" on failure |
| `disconnect WiFi` | leaves the network and stops reconnecting |
| `MQTT connect to host port client id` | true when connected; reconnects and subscribes again by itself |
| `MQTT connected` | true while the connection is open |
| `MQTT publish topic message` | text message, QoS 0 |
| `on MQTT message topic message` | runs for every message on the topic (`+` and `#` filters work); subscribes automatically |
| `MQTT last will topic message` | published by the broker when the board disappears; call it before `connect` |
| `MQTT disconnect` | closes the connection |

## Example

```
on start
    connect to WiFi "my-network" password "my-secret"
    MQTT connect to "192.168.0.10" port 1883 client id "espblocks1"
forever
    MQTT publish "espblocks/temperature" message "21"
    pause (ms) 5000
```

## Limits and warnings

* **The WiFi name and password are part of the program text and are uploaded to the board in clear text.** Do not share such projects.
* MQTT 3.1.1, QoS 0, no encryption, no user name or password yet. The client is the studio's own (`runtime/espbits/_umqtt.py`).
* Incoming messages are queued per handler (8 at most); the handler runs in its own task, one message after the other.
* The simulator pretends to be online: `connect` succeeds and `publish` is looped back to the matching `on MQTT message` blocks.
* This extension is for programs that talk to WiFi. The *upload* of programs over WiFi is a different feature: [mqtt-upload.md](../mqtt-upload.md).

More: [extensions.md](../extensions.md#wifi-http-and-mqtt-iot) - [all extensions](../extensions.md)
