// shims.d.ts - ambient declarations of the value-returning shims of 'pins'.
//
// PXT compiles a shim whose body is not empty as plain TypeScript (the body is the 'dummy'),
// so the simulator would never call pxsim.<namespace>.<function>. Declaring the function here
// (no body) makes the compiler call the simulator implementation in sim/*.ts.

declare namespace pins {
    /**
     * Reads a pin: 1 when it is high, 0 when it is low.
     * @param name the pin, eg: DigitalPin.P8
     */
    //% blockId=pins_digital_read block="digital read pin %name"
    //% weight=95 blockGap=8
    //% shim=pins::digitalReadPin
    function digitalReadPin(name: DigitalPin): number;

    /**
     * Reads the voltage of a pin as a number from 0 (0 V) to 1023 (3.3 V).
     * @param name the analog pin, eg: AnalogPin.P0
     */
    //% blockId=pins_analog_read block="analog read pin %name"
    //% weight=90 blockGap=8
    //% shim=pins::analogReadPin
    function analogReadPin(name: AnalogPin): number;
}
