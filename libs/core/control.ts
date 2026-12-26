// control.ts - "Advanced" helpers: time, reset, background tasks, serial and console.

/**
 * Control blocks: running time, reset and background tasks.
 */
//% color="#444444" weight=10 icon="\uf085" block="Control" advanced=true
namespace control {
    /**
     * Returns the milliseconds since the program started.
     */
    //% blockId=control_millis block="millis (ms)"
    //% weight=50
    //% shim=control::millis
    export function millis(): number { return 0; }

    /**
     * Restarts the board.
     */
    //% blockId=control_reset block="reset"
    //% weight=40
    //% shim=control::reset
    export function reset(): void { }

    /**
     * Runs code once in the background, in parallel to the other code.
     * @param body code to run in the background
     */
    //% blockId=control_in_background block="run in background"
    //% weight=30
    //% shim=control::inBackground
    export function inBackground(body: () => void): void { }
}

/**
 * Serial output over the USB cable (shown in the console below the simulator).
 */
//% color="#002050" weight=9 icon="\uf287" block="Serial" advanced=true
namespace serial {
    /**
     * Writes a line of text to the serial port.
     * @param text the text to write
     */
    //% blockId=serial_write_line block="serial write line %text"
    //% weight=50
    //% shim=serial::writeLine
    export function writeLine(text: string): void { }

    /**
     * Writes a name and value pair to the serial port.
     * @param name the name, eg: "x"
     * @param value the value
     */
    //% blockId=serial_write_value block="serial write value %name|= %value"
    //% weight=40
    //% shim=serial::writeValue
    export function writeValue(name: string, value: number): void { }
}
