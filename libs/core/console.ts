// console.ts - console.log() support used by the JavaScript and Python views.

//% color="#303030" weight=5 icon="\uf120" block="Console" advanced=true
namespace console {
    /**
     * Prints a line of text to the console.
     * @param text the text to print
     */
    //% weight=90 blockGap=8
    //% blockId=console_log block="console log %text"
    //% shim=console::log
    export function log(text: string): void { }
}
