// foxbit: Fox:bit (ESP32): 7x5 LED matrix, outputs on the strapping pins P0 / P6 / P12 (allowed on this board),
// analog reads on an ADC1 pin (P2) and an ADC2 pin (P1, fine while WiFi is off), the logo pad and the buttons.
// Wrong pin tables or a wrong matrix size would stop this program with an error.
led.plotColor(6, 4, Colors.Green)
led.plotColor(0, 0, Colors.Red)
led.unplot(0, 0)
basic.showNumber(7)
pins.digitalWritePin(DigitalPin.P0, 1)
pins.digitalWritePin(DigitalPin.P6, 1)
pins.digitalWritePin(DigitalPin.P12, 1)
pins.analogWritePin(DigitalPin.P8, 100)
basic.showNumber(pins.analogReadPin(AnalogPin.P2))
basic.showNumber(pins.analogReadPin(AnalogPin.P1))
music.playTone(Note.C, 40)
input.onButtonPressed(Button.A, function () {
    basic.showString("A")
})
input.onButtonPressed(Button.B, function () {
    led.plotColor(3, 2, Colors.White)
})
input.onPadTouched(TouchPad.P, function () {
    led.plotColor(6, 0, Colors.Blue)
})
input.onPadTouched(TouchPad.Y, function () {
    led.plotColor(0, 4, Colors.Blue)
})
