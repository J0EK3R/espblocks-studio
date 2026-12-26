// basic.ts - the "Basic" block category: text output on the OLED, pausing and the
// forever loop. The simulator implements the shims in sim/api.ts, the board
// implements the same Python names in runtime/espbits/basic.py.

/**
 * Basic blocks: show text and numbers, wait, and loop forever.
 */
//% color="#1E90FF" weight=100 icon="\uf00a" block="Basic"
namespace basic {
    /**
     * Shows a text on the display. Long texts wrap to the next line (on the Web-bit V2 and the Fox:bit the text
     * scrolls over the LED matrix and the block waits until it is done).
     * @param text the text to show, eg: "Hello!"
     */
    //% blockId=basic_show_string block="show string %text"
    //% text.shadowOptions.toString=true
    //% weight=90 blockGap=8
    //% shim=basic::showString async
    export function showString(text: string): void { }

    /**
     * Shows a number on the display.
     * @param value the number to show, eg: 5
     */
    //% blockId=basic_show_number block="show number %value"
    //% weight=89 blockGap=8
    //% shim=basic::showNumber async
    export function showNumber(value: number): void { }

    /**
     * Clears the display (the OLED, or the LED matrix of the Web-bit V2 and the Fox:bit).
     */
    //% blockId=basic_clear_screen block="clear screen"
    //% weight=80 blockGap=8
    //% shim=basic::clearScreen
    export function clearScreen(): void { }

    /**
     * Pauses the program for the given time. Other loops keep running.
     * @param ms how long to pause in milliseconds, eg: 100, 200, 500, 1000
     */
    //% blockId=basic_pause block="pause (ms) %ms"
    //% ms.shadow=timePicker
    //% weight=70 blockGap=8
    //% shim=basic::pause async
    export function pause(ms: number): void { }

    /**
     * Repeats the code inside forever, in the background.
     * @param body code to repeat forever
     */
    //% blockId=basic_forever block="forever"
    //% weight=60 blockAllowMultiple=1
    //% shim=basic::forever
    export function forever(body: () => void): void { }
}
