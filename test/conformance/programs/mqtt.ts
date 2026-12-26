// mqtt: WiFi, then publish a message to a topic we subscribed to ourselves (loopback).
// The second publish comes from a forever loop: messages are only handled after the start blocks finished.
wifi.connect("home", "secret")
mqtt.onMessage("espblocks/echo", function (message) {
    basic.showString(message)
})
mqtt.connect("broker.local", 1883, "espblocks1")
mqtt.publish("espblocks/echo", "hi")
basic.forever(function () {
    basic.pause(100)
    mqtt.publish("espblocks/other", "x")
})
