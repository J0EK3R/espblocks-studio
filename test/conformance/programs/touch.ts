// touch: touch pad handler and a pad query.
input.onPadTouched(TouchPad.H, function () {
    led.setColor(1, Colors.Green)
    oled.showText("H", 0, 0)
})
