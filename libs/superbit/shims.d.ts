// shims.d.ts - ambient declarations of the value-returning shims of 'superbit'.
//
// PXT compiles a shim whose body is not empty as plain TypeScript (the body is the 'dummy'),
// so the simulator would never call pxsim.<namespace>.<function>. Declaring the function here
// (no body) makes the compiler call the simulator implementation in sim/*.ts.

declare namespace superbit {
    /**
     * Measures a distance with an ultrasonic module (HC-SR04 style) in centimetres.
     * Returns -1 when no echo arrives. The module answers with 5 V: use a level shifter.
     * @param port the sensor port, eg: SensorPorts.P1P2
     */
    //% blockId=superbit_ultrasonic block="ultrasonic distance (cm) on %port"
    //% weight=40
    //% shim=superbit::ultrasonic
    function ultrasonic(port: SensorPorts): number;
}
