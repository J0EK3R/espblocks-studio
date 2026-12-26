// shims.d.ts - ambient declarations of the value-returning shims of 'core'.
//
// PXT compiles a shim whose body is not empty as plain TypeScript (the body is the 'dummy'),
// so the simulator would never call pxsim.<namespace>.<function>. Declaring the function here
// (no body) makes the compiler call the simulator implementation in sim/*.ts.

declare namespace input {
    /**
     * Returns true while the button is held down.
     * @param button the button to check
     */
    //% blockId=input_button_is_pressed block="button %button is pressed"
    //% weight=90
    //% shim=input::buttonIsPressed
    function buttonIsPressed(button: Button): boolean;

    /**
     * Returns true while the touch pad is touched.
     * @param pad the touch pad to check
     */
    //% blockId=input_pad_is_touched block="touch pad %pad is touched"
    //% weight=84
    //% shim=input::padIsTouched
    function padIsTouched(pad: TouchPad): boolean;

    /**
     * Reads the light level (0 = dark, 255 = bright).
     */
    //% blockId=input_light_level block="light level"
    //% weight=70 blockGap=8
    //% shim=input::lightLevel
    function lightLevel(): number;

    /**
     * Reads the sound level (0 = quiet, 255 = loud).
     */
    //% blockId=input_sound_level block="sound level"
    //% weight=69 blockGap=8
    //% shim=input::soundLevel
    function soundLevel(): number;

    /**
     * Reads the acceleration along an axis in milli-g.
     * @param dimension the axis to read
     */
    //% blockId=input_acceleration block="acceleration (mg) %dimension"
    //% weight=60 blockGap=8
    //% shim=input::acceleration
    function acceleration(dimension: Dimension): number;

    /**
     * Reads the pitch or roll angle in degrees.
     * @param kind the angle to read
     */
    //% blockId=input_rotation block="rotation (°) %kind"
    //% weight=59
    //% shim=input::rotation
    function rotation(kind: Rotation): number;
}

declare namespace control {
    /**
     * Returns the milliseconds since the program started.
     */
    //% blockId=control_millis block="millis (ms)"
    //% weight=50
    //% shim=control::millis
    function millis(): number;
}

declare namespace music {
    /**
     * Returns the tempo in beats per minute.
     */
    //% blockId=music_tempo block="tempo (bpm)"
    //% weight=49
    //% shim=music::tempo
    function tempo(): number;
}

declare namespace espboard {
    /**
     * Selects the board profile of the simulator (pins, LEDs, display). Called once by the hardware
     * package (libs/hw---*) of the project; it has no block.
     * @param id board id, eg: "iotbit"
     */
    //% shim=espboard::select
    function select(id: string): void;
}
