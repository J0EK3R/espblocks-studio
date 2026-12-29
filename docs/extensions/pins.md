# Pins extension (`pins`)

Digital, analog and servo access to the edge connector pins P0 .. P20. Category **Pins** (grey, in the "Advanced" part of the toolbox).
The extension comes with `superbit` and `neopixel`; add it by itself from the Extensions dialog when you only need pins.

**Boards:** all four. The pin names are the edge connector names; the GPIO behind each name comes from the board file, so the same
block drives a different GPIO on a Web-bit V2: see the pin pages ([iot:bit](../pins-iotbit.md), [Matrix-bit](../pins-matrixbit.md),
[Fox:bit](../pins-foxbit.md), [Web-bit V2](../pins-webbit-v2.md)).

## Blocks

| Block | What it does |
| --- | --- |
| `digital write pin P to value` | sets the pin high (1) or low (0) |
| `digital read pin P` | 1 when the pin is high, 0 when it is low |
| `analog write pin P to value` | PWM at 1 kHz, 0 (always low) to 1023 (always high) |
| `analog read pin P` | 0 (0 V) to 1023 (3.3 V); pins P0 .. P10 |
| `servo write pin P to value` | hobby servo, 50 Hz, angle 0 to 180 (pulse 600 us + 10 us per degree) |

## Example

```
on start
    servo write pin P8 to 90
forever
    digital write pin P9 to 1
    pause (ms) 500
    digital write pin P9 to 0
    pause (ms) 500
```

## Limits

The runtime refuses a pin with a readable error (shown in the console) when it is not connected on the board, used by the board
(buttons, buzzer, on-board LEDs, I2C), input only (GPIO34 .. 39) and the program wants an output, a boot strapping pin used as output,
without an ADC1 channel for `analog read` (ADC2 does not work together with WiFi), or already used by another feature. The list with
reasons is in [extensions.md](../extensions.md#pins-pins). When the program ends the PWM duty is set to 0 and output pins go low.

**Hazard:** ESP32 pins are 3.3 V and must not be connected to 5 V signals.

[All extensions](../extensions.md)
