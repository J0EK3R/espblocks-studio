// webbit: Web-bit V2 (ESP32-S2): LED matrix, edge pins that differ from the iot:bit, buttons and touch.
// P3 is input only on the iot:bit and P12 does not exist there, so a wrong pin table would stop this program.
led.plotColor(2, 1, Colors.Green)
led.plotColor(0, 0, Colors.Red)
led.unplot(0, 0)
basic.showNumber(7)
pins.digitalWritePin(DigitalPin.P3, 1)
pins.digitalWritePin(DigitalPin.P12, 1)
pins.analogWritePin(DigitalPin.P8, 100)
basic.showNumber(pins.analogReadPin(AnalogPin.P5))
input.onButtonPressed(Button.A, function () {
    basic.showString("A")
})
input.onPadTouched(TouchPad.Y, function () {
    led.plotColor(4, 4, Colors.Blue)
})
