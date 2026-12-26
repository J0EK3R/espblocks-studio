// matrixbit: mPython compatible Matrix-bit: OLED text, RGB LEDs, edge pins of the iot:bit map, touch pad.
basic.showString("Matrix")
led.showColor(Colors.Blue)
pins.digitalWritePin(DigitalPin.P8, 1)
pins.servoWritePin(DigitalPin.P13, 90)
input.onButtonPressed(Button.B, function () {
    oled.showText("B", 0, 16)
})
