// oled.ts - blocks for the 128x64 monochrome OLED display (I2C 0x3C).
// Drawing only changes a frame buffer; the board shows it a few times per second.

/**
 * OLED display blocks: text, numbers, lines, rectangles and single pixels.
 */
//% color="#00A0A0" weight=85 icon="\uf108" block="OLED"
namespace oled {
    /**
     * Writes a text at a pixel position (8x8 pixel characters, 16 per line).
     * @param text the text to write, eg: "Hello"
     * @param x horizontal pixel position, eg: 0
     * @param y vertical pixel position, eg: 0
     */
    //% blockId=oled_show_text block="oled show text %text|at x %x|y %y"
    //% x.min=0 x.max=127 y.min=0 y.max=63
    //% weight=100 blockGap=8
    //% shim=oled::showText
    export function showText(text: string, x: number, y: number): void { }

    /**
     * Writes a number at a pixel position.
     * @param value the number to write, eg: 42
     * @param x horizontal pixel position, eg: 0
     * @param y vertical pixel position, eg: 0
     */
    //% blockId=oled_show_number block="oled show number %value|at x %x|y %y"
    //% x.min=0 x.max=127 y.min=0 y.max=63
    //% weight=95 blockGap=8
    //% shim=oled::showNumber
    export function showNumber(value: number, x: number, y: number): void { }

    /**
     * Clears the whole OLED display.
     */
    //% blockId=oled_clear block="oled clear"
    //% weight=90 blockGap=8
    //% shim=oled::clear
    export function clear(): void { }

    /**
     * Draws a line.
     * @param x1 start x, eg: 0
     * @param y1 start y, eg: 0
     * @param x2 end x, eg: 127
     * @param y2 end y, eg: 63
     */
    //% blockId=oled_draw_line block="oled draw line x1 %x1|y1 %y1|x2 %x2|y2 %y2"
    //% weight=80 blockGap=8
    //% shim=oled::drawLine
    export function drawLine(x1: number, y1: number, x2: number, y2: number): void { }

    /**
     * Draws a rectangle.
     * @param x left, eg: 10
     * @param y top, eg: 10
     * @param width width in pixels, eg: 30
     * @param height height in pixels, eg: 20
     * @param fill true to fill the rectangle
     */
    //% blockId=oled_draw_rect block="oled draw rectangle x %x|y %y|width %width|height %height|filled %fill"
    //% fill.shadow=toggleYesNo
    //% weight=70 blockGap=8
    //% shim=oled::drawRect
    export function drawRect(x: number, y: number, width: number, height: number, fill: boolean): void { }

    /**
     * Turns one pixel on or off.
     * @param x horizontal position, eg: 64
     * @param y vertical position, eg: 32
     * @param on true to light the pixel
     */
    //% blockId=oled_set_pixel block="oled set pixel x %x|y %y|on %on"
    //% on.shadow=toggleOnOff
    //% weight=60 blockGap=8
    //% shim=oled::setPixel
    export function setPixel(x: number, y: number, on: boolean): void { }

    /**
     * Inverts the colours of the whole display.
     * @param on true to invert
     */
    //% blockId=oled_invert block="oled invert %on"
    //% on.shadow=toggleOnOff
    //% weight=50
    //% shim=oled::invert
    export function invert(on: boolean): void { }
}
