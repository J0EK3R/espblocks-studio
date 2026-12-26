// radio: group, number / string / value packets over the ESP-NOW radio blocks.
radio.setGroup(7)
radio.setTransmitPower(5)
radio.sendNumber(42)
radio.sendString("hi")
radio.sendValue("t", 3)
