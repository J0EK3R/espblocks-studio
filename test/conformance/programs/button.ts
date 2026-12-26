// button: handlers on A and B with a counter variable.
let counter = 0
input.onButtonPressed(Button.A, function () {
    counter += 1
    basic.showNumber(counter)
})
input.onButtonPressed(Button.B, function () {
    counter = 0
    basic.showString("reset")
})
