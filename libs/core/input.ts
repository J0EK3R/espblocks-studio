// input.ts - the "Input" block category: buttons, touch pads, light and sound
// level, motion sensor and gestures.

/** The two on-board buttons. */
enum Button {
    //% block="A"
    A = 1,
    //% block="B"
    B = 2,
    //% block="A+B"
    AB = 3
}

/** The six on-board touch pads (letters of the original board). */
enum TouchPad {
    //% block="P"
    P = 0,
    //% block="Y"
    Y = 1,
    //% block="T"
    T = 2,
    //% block="H"
    H = 3,
    //% block="O"
    O = 4,
    //% block="N"
    N = 5
}

/** Gestures detected by the motion sensor. */
enum Gesture {
    //% block="shake"
    Shake = 1,
    //% block="tilt left"
    TiltLeft = 2,
    //% block="tilt right"
    TiltRight = 3,
    //% block="logo up"
    LogoUp = 4,
    //% block="logo down"
    LogoDown = 5
}

/** Acceleration axes. */
enum Dimension {
    //% block="x"
    X = 0,
    //% block="y"
    Y = 1,
    //% block="z"
    Z = 2
}

/** Rotation angles. */
enum Rotation {
    //% block="pitch"
    Pitch = 0,
    //% block="roll"
    Roll = 1
}

/**
 * Input blocks: buttons, touch, light, sound and motion.
 */
//% color="#D400D4" weight=95 icon="\uf192" block="Input"
namespace input {
    /**
     * Does something when a button is pressed.
     * @param button the button to watch
     * @param body code to run when the button is pressed
     */
    //% blockId=input_on_button_pressed block="on button %button pressed"
    //% weight=100
    //% shim=input::onButtonPressed
    export function onButtonPressed(button: Button, body: () => void): void { }

    /**
     * Returns true while the button is held down.
     * @param button the button to check
     */
    //% blockId=input_button_is_pressed block="button %button is pressed"
    //% weight=90
    //% shim=input::buttonIsPressed
    export function buttonIsPressed(button: Button): boolean { return false; }

    /**
     * Does something when a touch pad is touched.
     * @param pad the touch pad to watch
     * @param body code to run when the pad is touched
     */
    //% blockId=input_on_pad_touched block="on touch pad %pad touched"
    //% weight=85
    //% shim=input::onPadTouched
    export function onPadTouched(pad: TouchPad, body: () => void): void { }

    /**
     * Returns true while the touch pad is touched.
     * @param pad the touch pad to check
     */
    //% blockId=input_pad_is_touched block="touch pad %pad is touched"
    //% weight=84
    //% shim=input::padIsTouched
    export function padIsTouched(pad: TouchPad): boolean { return false; }

    /**
     * Does something when a gesture happens.
     * @param gesture the gesture to watch
     * @param body code to run when the gesture is detected
     */
    //% blockId=input_on_gesture block="on %gesture"
    //% weight=80
    //% shim=input::onGesture
    export function onGesture(gesture: Gesture, body: () => void): void { }

    /**
     * Reads the light level (0 = dark, 255 = bright).
     */
    //% blockId=input_light_level block="light level"
    //% weight=70 blockGap=8
    //% shim=input::lightLevel
    export function lightLevel(): number { return 0; }

    /**
     * Reads the sound level (0 = quiet, 255 = loud).
     */
    //% blockId=input_sound_level block="sound level"
    //% weight=69 blockGap=8
    //% shim=input::soundLevel
    export function soundLevel(): number { return 0; }

    /**
     * Reads the acceleration along an axis in milli-g.
     * @param dimension the axis to read
     */
    //% blockId=input_acceleration block="acceleration (mg) %dimension"
    //% weight=60 blockGap=8
    //% shim=input::acceleration
    export function acceleration(dimension: Dimension): number { return 0; }

    /**
     * Reads the pitch or roll angle in degrees.
     * @param kind the angle to read
     */
    //% blockId=input_rotation block="rotation (°) %kind"
    //% weight=59
    //% shim=input::rotation
    export function rotation(kind: Rotation): number { return 0; }
}
