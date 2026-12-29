# Super:bit extension (`superbit`)

Motors, servos, steppers and an ultrasonic sensor on a Super:bit style expansion board: a PCA9685 PWM chip on the I2C bus (P19 / P20,
address 0x40, 50 Hz). Category **Super:bit** (orange). Depends on the `pins` extension.

**Boards:** any board whose edge connector sits in a Super:bit; the iot:bit has limits (below). Tested on the bench with a Fox:bit on a
Super:bit (motor, 180 degree servo); the other boards and the stepper were not tried.

## Blocks

| Block | What it does |
| --- | --- |
| `motor M speed S` | DC motor M1 .. M4, speed -255 .. 255 |
| `motor M1 speed .. motor M2 speed ..` | two motors at the same time |
| `motor stop M`, `motor stop all` | coast; stop all also ends stepper moves |
| `servo S angle A` | 180 degree servo S1 .. S8 |
| `servo 270 S angle A`, `servo 360 S direction speed` | 270 degree servo, continuous rotation servo (forward / reverse / stop) |
| `servo off S` | no pulses, the servo can be turned by hand |
| `stepper B degrees`, `stepper B turn turns`, `stepper B1 .. B2 ..` | 28BYJ-48 stepper on B1 / B2; the block waits until the move is done |
| `ultrasonic distance (cm) on port` | HC-SR04 style sensor, -1 when no echo arrives |

Servo pulses: 600 us + 10 us per degree. Motor M1 uses channels 8 / 9, M2 10 / 11, M3 12 / 13, M4 14 / 15; the stepper B1 uses 8 .. 11,
B2 12 .. 15, so a motor and a stepper on the same channels exclude each other.

## Example

```
on start
    motor M1 speed 100
    pause (ms) 1000
    motor stop all
    servo S1 angle 90
```

## Limits

* Ultrasonic ports: on the iot:bit only `P1 P2` and `P0 P3` work. `P4 P6`, `P10 P9`, `P7 P8` and `P5 P11` are used by the board and refused.
* The RGB LEDs of the original Super:bit on P12 are not offered (P12 is not connected on the iot:bit).
* Not part of this version: DHT11, infrared, PIR, rocker and the melodies of the original library.
* **Hazard:** the ultrasonic echo is 5 V; use a voltage divider or level shifter for the 3.3 V pin.
* The chip on the bench board is a PCA9685 clone that drives a channel fully on with the usual "full off" bit; the runtime writes
  off as 0 / 0 for that reason.

More: [extensions.md](../extensions.md#superbit-superbit) - [all extensions](../extensions.md)
