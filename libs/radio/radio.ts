// radio.ts - Radio blocks (micro:bit style) on ESP-NOW broadcast: boards of the same group hear each other.
//
// Like the micro:bit radio this is NOT private: anyone with an ESP32 can send and receive, nothing is encrypted and
// a packet is not acknowledged. The group is a software filter. See docs/radio.md.

/** Properties of the last received radio packet. */
enum RadioPacketProperty {
    //% block="signal strength"
    SignalStrength = 0,
    //% block="serial number"
    SerialNumber = 1,
    //% block="time"
    Time = 2
}

/**
 * Sends and receives numbers, texts and name / value pairs between boards over ESP-NOW (2.4 GHz WiFi radio).
 */
//% color="#E63022" weight=63 icon="\uf012" block="Radio"
namespace radio {
    /**
     * Sets the group (0 to 255). Only boards in the same group hear each other.
     * @param id the group, eg: 1
     */
    //% blockId=radio_set_group block="radio set group %id"
    //% id.min=0 id.max=255
    //% weight=100 blockGap=8
    //% shim=radio::setGroup
    export function setGroup(id: number): void { }

    /**
     * Sets the radio channel (1 to 13). All boards that talk to each other need the same channel. While the board is
     * connected to a WiFi network the channel of that network is used instead.
     * @param channel the channel, eg: 1
     */
    //% blockId=radio_set_channel block="radio set channel %channel"
    //% channel.min=1 channel.max=13
    //% weight=95 blockGap=8
    //% shim=radio::setChannel
    export function setChannel(channel: number): void { }

    /**
     * Sets the transmit power (0 weakest to 7 strongest).
     * @param power the power, eg: 6
     */
    //% blockId=radio_set_power block="radio set transmit power %power"
    //% power.min=0 power.max=7
    //% weight=90 blockGap=8
    //% shim=radio::setTransmitPower
    export function setTransmitPower(power: number): void { }

    /**
     * Sends the serial number of this board with every packet (off by default).
     * @param transmit true to send it
     */
    //% blockId=radio_set_serial block="radio set transmit serial number %transmit"
    //% weight=85 blockGap=8
    //% shim=radio::setTransmitSerialNumber
    export function setTransmitSerialNumber(transmit: boolean): void { }

    /**
     * Sends a number to all boards in the group.
     * @param value the number, eg: 1
     */
    //% blockId=radio_send_number block="radio send number %value"
    //% weight=80 blockGap=8
    //% shim=radio::sendNumber
    export function sendNumber(value: number): void { }

    /**
     * Sends a text (up to 200 bytes) to all boards in the group.
     * @param text the text, eg: "hello"
     */
    //% blockId=radio_send_string block="radio send string %text"
    //% weight=75 blockGap=8
    //% shim=radio::sendString
    export function sendString(text: string): void { }

    /**
     * Sends a name with a number (the name is cut to 16 bytes) to all boards in the group.
     * @param name the name, eg: "temp"
     * @param value the number, eg: 21
     */
    //% blockId=radio_send_value block="radio send value %name|= %value"
    //% weight=70 blockGap=8
    //% shim=radio::sendValue
    export function sendValue(name: string, value: number): void { }

    /**
     * Runs the blocks inside when a number arrives.
     */
    //% blockId=radio_on_number block="on radio received %receivedNumber"
    //% draggableParameters="reporter"
    //% weight=60 blockGap=8
    //% shim=radio::onReceivedNumber
    export function onReceivedNumber(handler: (receivedNumber: number) => void): void { }

    /**
     * Runs the blocks inside when a text arrives.
     */
    //% blockId=radio_on_string block="on radio received %receivedString"
    //% draggableParameters="reporter"
    //% weight=55 blockGap=8
    //% shim=radio::onReceivedString
    export function onReceivedString(handler: (receivedString: string) => void): void { }

    /**
     * Runs the blocks inside when a name / number pair arrives.
     */
    //% blockId=radio_on_value block="on radio received %name|%value"
    //% draggableParameters="reporter"
    //% weight=50 blockGap=8
    //% shim=radio::onReceivedValue
    export function onReceivedValue(handler: (name: string, value: number) => void): void { }
}
