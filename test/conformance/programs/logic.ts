// logic: loops, conditions, math and text conversion.
let total = 0
for (let i = 0; i <= 3; i++) {
    total += i
}
if (total > 5 && total != 7) {
    basic.showNumber(total)
} else {
    basic.showString("no")
}
let r = Math.round(2.5) + Math.floor(1.9)
basic.showNumber(r)
let label = "n=" + r
oled.showText(label, 0, 16)
let k = 0
while (k < 3) {
    k += 1
}
oled.showNumber(k, 0, 24)
