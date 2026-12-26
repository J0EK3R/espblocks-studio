// iot.ts - blocks for WiFi, a simple HTTP request and MQTT.
//
// WARNING: the WiFi name and password are part of the program text and are uploaded to the
// board in clear text. Do not share projects that contain real credentials.

/**
 * Connects the board to a WiFi network (2.4 GHz) and makes simple web requests.
 */
//% color="#3C78D8" weight=65 icon="\uf1eb" block="WiFi"
namespace wifi {





    /**
     * Disconnects from the network and stops reconnecting.
     */
    //% blockId=wifi_disconnect block="disconnect WiFi"
    //% weight=70
    //% shim=wifi::disconnect
    export function disconnect(): void { }
}

/**
 * Sends and receives short text messages through an MQTT broker (no encryption, QoS 0).
 */
//% color="#8E44AD" weight=64 icon="\uf1e0" block="MQTT"
namespace mqtt {
    /**
     * Sets a message the broker publishes when the board disappears. Call it before "connect".
     * @param topic where to publish, eg: "espblocks/status"
     * @param message the text, eg: "offline"
     */
    //% blockId=mqtt_set_last_will block="MQTT last will topic %topic|message %message"
    //% weight=95 blockGap=8
    //% shim=mqtt::setLastWill
    export function setLastWill(topic: string, message: string): void { }



    /**
     * Sends a text message to a topic.
     * @param topic the topic, eg: "espblocks/temperature"
     * @param message the text, eg: "21"
     */
    //% blockId=mqtt_publish block="MQTT publish %topic|message %message"
    //% weight=85 blockGap=8
    //% shim=mqtt::publish
    export function publish(topic: string, message: string): void { }

    /**
     * Runs the blocks inside when a message arrives on a topic (subscribes automatically).
     * @param topic the topic, eg: "espblocks/command"
     */
    //% blockId=mqtt_on_message block="on MQTT message %topic|%message"
    //% draggableParameters="reporter"
    //% weight=80 blockGap=8
    //% shim=mqtt::onMessage
    export function onMessage(topic: string, handler: (message: string) => void): void { }

    /**
     * Closes the MQTT connection.
     */
    //% blockId=mqtt_disconnect block="MQTT disconnect"
    //% weight=70
    //% shim=mqtt::disconnect
    export function disconnect(): void { }
}
