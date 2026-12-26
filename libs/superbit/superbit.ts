// superbit.ts - blocks for a Super:bit style expansion board: 4 DC motors, 8 servos and
// 2 stepper motors driven by a PCA9685 PWM chip on the shared I2C bus (address 0x40).
//
// Block names follow the usual Super:bit worksheets so that they are recognisable; the code
// and the maths are our own (see runtime/espbits/superbit.py and docs/superbit.md).

/** DC motor outputs of the board. */
enum Motors {
    //% block="M1"
    M1 = 1,
    //% block="M2"
    M2 = 2,
    //% block="M3"
    M3 = 3,
    //% block="M4"
    M4 = 4
}

/** Servo outputs of the board. */
enum Servos {
    //% block="S1"
    S1 = 1,
    //% block="S2"
    S2 = 2,
    //% block="S3"
    S3 = 3,
    //% block="S4"
    S4 = 4,
    //% block="S5"
    S5 = 5,
    //% block="S6"
    S6 = 6,
    //% block="S7"
    S7 = 7,
    //% block="S8"
    S8 = 8
}

/** Stepper motor outputs (they share the pins of the DC motors). */
enum Steppers {
    //% block="B1"
    B1 = 1,
    //% block="B2"
    B2 = 2
}

/** Direction of a continuous rotation servo. */
enum ServoDirection {
    //% block="forward"
    Forward = 1,
    //% block="reverse"
    Reverse = 2,
    //% block="stop"
    Stop = 3
}

/** Turn amounts for steppers (value = degrees). */
enum StepperTurns {
    //% block="1/4"
    QuarterTurn = 90,
    //% block="1/2"
    HalfTurn = 180,
    //% block="1"
    OneTurn = 360,
    //% block="2"
    TwoTurns = 720,
    //% block="3"
    ThreeTurns = 1080,
    //% block="4"
    FourTurns = 1440,
    //% block="5"
    FiveTurns = 1800
}

/** Sensor ports of the board (the two edge pins of each port). */
enum SensorPorts {
    //% block="P4 P6"
    P4P6 = 1,
    //% block="P1 P2"
    P1P2 = 2,
    //% block="P0 P3"
    P0P3 = 3,
    //% block="P10 P9"
    P10P9 = 4,
    //% block="P7 P8"
    P7P8 = 5,
    //% block="P5 P11"
    P5P11 = 6
}

/**
 * Motors, servos and steppers of the Super:bit expansion board.
 */
//% color="#EA8A00" weight=70 icon="\uf1b9" block="Super:bit"
namespace superbit {
    /**
     * Runs a DC motor.
     * @param motor which motor, eg: Motors.M1
     * @param speed -255 (full reverse) to 255 (full forward), eg: 150
     */
    //% blockId=superbit_motor_run block="motor %motor|speed %speed"
    //% speed.min=-255 speed.max=255
    //% weight=100 blockGap=8
    //% shim=superbit::motorRun
    export function motorRun(motor: Motors, speed: number): void { }

    /**
     * Runs two DC motors at the same time.
     * @param motor1 first motor, eg: Motors.M1
     * @param speed1 speed of the first motor, eg: 150
     * @param motor2 second motor, eg: Motors.M2
     * @param speed2 speed of the second motor, eg: 150
     */
    //% blockId=superbit_motor_run_dual block="motor %motor1|speed %speed1|motor %motor2|speed %speed2"
    //% speed1.min=-255 speed1.max=255 speed2.min=-255 speed2.max=255
    //% weight=95 blockGap=8
    //% shim=superbit::motorRunDual
    export function motorRunDual(motor1: Motors, speed1: number, motor2: Motors, speed2: number): void { }

    /**
     * Stops one DC motor.
     * @param motor which motor, eg: Motors.M1
     */
    //% blockId=superbit_motor_stop block="motor stop %motor"
    //% weight=90 blockGap=8
    //% shim=superbit::motorStop
    export function motorStop(motor: Motors): void { }

    /**
     * Stops all DC motors.
     */
    //% blockId=superbit_motor_stop_all block="motor stop all"
    //% weight=85 blockGap=8
    //% shim=superbit::motorStopAll
    export function motorStopAll(): void { }

    /**
     * Moves a 180 degree servo.
     * @param servo which servo, eg: Servos.S1
     * @param angle 0 to 180 degrees, eg: 90
     */
    //% blockId=superbit_servo block="servo %servo|angle %angle"
    //% angle.min=0 angle.max=180
    //% weight=80 blockGap=8
    //% shim=superbit::servo
    export function servo(servo: Servos, angle: number): void { }

    /**
     * Moves a 270 degree servo.
     * @param servo which servo, eg: Servos.S1
     * @param angle 0 to 270 degrees, eg: 135
     */
    //% blockId=superbit_servo270 block="servo 270 %servo|angle %angle"
    //% angle.min=0 angle.max=270
    //% weight=75 blockGap=8
    //% shim=superbit::servo270
    export function servo270(servo: Servos, angle: number): void { }

    /**
     * Spins a continuous rotation (360 degree) servo.
     * @param servo which servo, eg: Servos.S1
     * @param direction forward, reverse or stop
     * @param speed 0 to 90, eg: 30
     */
    //% blockId=superbit_servo360 block="servo 360 %servo|%direction|speed %speed"
    //% speed.min=0 speed.max=90
    //% weight=70 blockGap=8
    //% shim=superbit::servo360
    export function servo360(servo: Servos, direction: ServoDirection, speed: number): void { }

    /**
     * Stops the pulses of a servo so that it can be turned by hand.
     * @param servo which servo, eg: Servos.S1
     */
    //% blockId=superbit_servo_off block="servo off %servo"
    //% weight=65 blockGap=8
    //% shim=superbit::servoOff
    export function servoOff(servo: Servos): void { }

    /**
     * Turns a stepper motor by an angle and waits until it is done.
     * @param stepper which stepper, eg: Steppers.B1
     * @param degrees angle in degrees, negative turns backwards, eg: 360
     */
    //% blockId=superbit_stepper_degree block="stepper %stepper|turn %degrees|degrees"
    //% weight=60 blockGap=8
    //% shim=superbit::stepperDegree async
    export function stepperDegree(stepper: Steppers, degrees: number): void { }

    /**
     * Turns a stepper motor by full or part turns and waits until it is done.
     * @param stepper which stepper, eg: Steppers.B1
     * @param turns how far to turn
     */
    //% blockId=superbit_stepper_turn block="stepper %stepper|turn %turns|turns"
    //% weight=55 blockGap=8
    //% shim=superbit::stepperTurn async
    export function stepperTurn(stepper: Steppers, turns: StepperTurns): void { }

    /**
     * Turns both stepper motors at the same time and waits until both are done.
     * @param degrees1 angle of B1, eg: 360
     * @param degrees2 angle of B2, eg: 360
     */
    //% blockId=superbit_stepper_dual block="stepper B1 %degrees1|degrees B2 %degrees2|degrees"
    //% weight=50 blockGap=8
    //% shim=superbit::stepperDual async
    export function stepperDual(degrees1: number, degrees2: number): void { }

}
