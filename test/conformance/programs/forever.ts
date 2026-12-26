// forever: two parallel loops with different periods; compared by event order of the first entries.
basic.forever(function () {
    led.showColor(Colors.Red)
    basic.pause(100)
    led.showColor(Colors.Blue)
    basic.pause(100)
})
basic.forever(function () {
    oled.showText("tick", 0, 0)
    basic.pause(250)
})
