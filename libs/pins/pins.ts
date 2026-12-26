// pins.ts - blocks for the pins of the edge connector (digital, analog, servo).
//
// The pin names P0..P20 are the names printed on the board; the runtime maps them to
// GPIOs with the pin table of the selected board (runtime/espbits/boards/<id>.py) and
// refuses unsafe uses (not routed, input only, strapping, used by the board itself).

/** Edge connector pins that can be used as digital pins. */
enum DigitalPin {
    //% block="P0"
    P0 = 0,
    //% block="P1"
    P1 = 1,
    //% block="P2"
    P2 = 2,
    //% block="P3"
    P3 = 3,
    //% block="P4"
    P4 = 4,
    //% block="P5"
    P5 = 5,
    //% block="P6"
    P6 = 6,
    //% block="P7"
    P7 = 7,
    //% block="P8"
    P8 = 8,
    //% block="P9"
    P9 = 9,
    //% block="P10"
    P10 = 10,
    //% block="P11"
    P11 = 11,
    //% block="P12"
    P12 = 12,
    //% block="P13"
    P13 = 13,
    //% block="P14"
    P14 = 14,
    //% block="P15"
    P15 = 15,
    //% block="P16"
    P16 = 16,
    //% block="P19"
    P19 = 19,
    //% block="P20"
    P20 = 20
}

/**
 * Edge connector pins that may have an analog input (ADC1, safe with WiFi). Which of them work depends on
 * the board: P0 - P4 and P10 on the iot:bit / Matrix-bit, P1 - P9 on the Web-bit V2; the others stop the
 * program with a message.
 */
enum AnalogPin {
    //% block="P0"
    P0 = 0,
    //% block="P1"
    P1 = 1,
    //% block="P2"
    P2 = 2,
    //% block="P3"
    P3 = 3,
    //% block="P4"
    P4 = 4,
    //% block="P5"
    P5 = 5,
    //% block="P6"
    P6 = 6,
    //% block="P7"
    P7 = 7,
    //% block="P8"
    P8 = 8,
    //% block="P9"
    P9 = 9,
    //% block="P10"
    P10 = 10
}

/**
 * Pin blocks of the edge connector.
 */
//% color="#A9A9A9" weight=60 icon="\uf192" block="Pins" advanced=true
namespace pins {
    /**
     * Sets a pin to high (1) or low (0).
     * @param name the pin, eg: DigitalPin.P8
     * @param value 0 or 1, eg: 1
     */
    //% blockId=pins_digital_write block="digital write pin %name|to %value"
    //% value.min=0 value.max=1
    //% weight=100 blockGap=8
    //% shim=pins::digitalWritePin
    export function digitalWritePin(name: DigitalPin, value: number): void { }



    /**
     * Outputs a PWM signal; 0 is always low, 1023 always high.
     * @param name the pin, eg: DigitalPin.P8
     * @param value duty 0 to 1023, eg: 512
     */
    //% blockId=pins_analog_write block="analog write pin %name|to %value"
    //% value.min=0 value.max=1023
    //% weight=85 blockGap=8
    //% shim=pins::analogWritePin
    export function analogWritePin(name: DigitalPin, value: number): void { }

    /**
     * Moves a hobby servo on a pin to an angle (50 Hz pulses, 0.6 to 2.4 ms).
     * @param name the pin, eg: DigitalPin.P8
     * @param value angle 0 to 180, eg: 90
     */
    //% blockId=pins_servo_write block="servo write pin %name|to %value"
    //% value.min=0 value.max=180
    //% weight=80
    //% shim=pins::servoWritePin
    export function servoWritePin(name: DigitalPin, value: number): void { }
}
