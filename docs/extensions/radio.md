# Radio extension (`radio`)

Send numbers, texts and name / value pairs between boards, like the micro:bit radio. It uses ESP-NOW broadcast (the 2.4 GHz WiFi
radio): no router, no pairing. Category **Radio** (red). The full description is [radio.md](../radio.md).

**Boards:** all four. Between simulator windows of one browser the simulator exchanges packets too.

## Blocks

| Block | What it does |
| --- | --- |
| `radio set group G` | 0 .. 255; only boards in the same group hear each other |
| `radio set channel C` | 1 .. 13, the same on all boards; while the board is connected to WiFi the channel of that network is used |
| `radio set transmit power P` | 0 weakest .. 7 strongest |
| `radio set transmit serial number on/off` | add the board's serial number to every packet (off by default) |
| `radio send number N`, `radio send string T`, `radio send value name = N` | to all boards in the group; text up to 200 bytes, names cut to 16 bytes |
| `on radio received number / string / name value` | runs when a packet of that kind arrives |
| `radio received packet signal strength / serial number / time` | property of the last packet |

## Example

```
on start
    radio set group 1
on button A pressed
    radio send number 1
on radio received number
    show number received number
```

## Limits

* **Not secure:** anybody in range can listen to or send to a group. Do not send secrets; the secure upload is a different feature.
* The radio starts with the first radio block, not at boot, and is shared with the wireless upload and with WiFi / MQTT.

More: [radio.md](../radio.md) - [extensions.md](../extensions.md#radio-task-204) - [all extensions](../extensions.md)
