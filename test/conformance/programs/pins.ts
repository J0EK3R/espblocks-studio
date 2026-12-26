// pins: digital, PWM and servo output on edge pins.
pins.digitalWritePin(DigitalPin.P8, 1)
pins.analogWritePin(DigitalPin.P9, 300)
pins.servoWritePin(DigitalPin.P13, 135)
basic.showNumber(pins.digitalReadPin(DigitalPin.P8))
pins.digitalWritePin(DigitalPin.P8, 0)
