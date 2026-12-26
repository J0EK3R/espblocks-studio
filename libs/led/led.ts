// led.ts - blocks for the on-board RGB LEDs (three WS2812B, or the LED matrix of the Web-bit V2 (5x5) and the Fox:bit (7x5)).

/** Common LED colours (0xRRGGBB). */
enum Colors {
    //% block="red"
    Red = 0xFF0000,
    //% block="orange"
    Orange = 0xFFA500,
    //% block="yellow"
    Yellow = 0xFFFF00,
    //% block="green"
    Green = 0x00FF00,
    //% block="blue"
    Blue = 0x0000FF,
    //% block="indigo"
    Indigo = 0x4B0082,
    //% block="violet"
    Violet = 0x8A2BE2,
    //% block="purple"
    Purple = 0xFF00FF,
    //% block="white"
    White = 0xFFFFFF,
    //% block="black"
    Black = 0x000000
}

/**
 * RGB LED blocks for the on-board LEDs (three LEDs, or the 25 / 35 pixels of the Web-bit V2 / Fox:bit matrix).
 */
//% color="#FF6A00" weight=88 icon="\uf0eb" block="LED"
namespace led {
    /**
     * Sets one LED to a colour.
     * @param index which LED, 0 to 2, eg: 0
     * @param color the colour to show
     */
    //% blockId=led_set_color block="set LED %index|to %color"
    //% index.min=0 index.max=2
    //% color.shadow=led_colors
    //% weight=100 blockGap=8
    //% shim=led::setColor
    export function setColor(index: number, color: number): void { }

    /**
     * Shows one colour on all three LEDs.
     * @param color the colour to show
     */
    //% blockId=led_show_color block="show color %color"
    //% color.shadow=led_colors
    //% weight=95 blockGap=8
    //% shim=led::showColor
    export function showColor(color: number): void { }

    /**
     * Makes a colour from red, green and blue parts.
     * @param red red part 0-255, eg: 255
     * @param green green part 0-255, eg: 0
     * @param blue blue part 0-255, eg: 128
     */
    //% blockId=led_rgb block="red %red|green %green|blue %blue"
    //% red.min=0 red.max=255 green.min=0 green.max=255 blue.min=0 blue.max=255
    //% weight=90 blockGap=8
    //% shim=led::rgb
    export function rgb(red: number, green: number, blue: number): number { return (red << 16) | (green << 8) | blue; }

    /**
     * A named colour (use it in the "set LED" and "show color" blocks).
     * @param color the colour
     */
    //% blockId=led_colors block="%color"
    //% shim=TD_ID
    //% weight=80 blockGap=8
    export function colors(color: Colors): number { return color; }

    /**
     * Sets the brightness of the LEDs.
     * @param brightness 0 (off) to 255 (full), eg: 64
     */
    //% blockId=led_set_brightness block="set LED brightness %brightness"
    //% brightness.min=0 brightness.max=255
    //% weight=70 blockGap=8
    //% shim=led::setBrightness
    export function setBrightness(brightness: number): void { }

    /**
     * Shows a rainbow across the three LEDs.
     */
    //% blockId=led_rainbow block="show rainbow"
    //% weight=60 blockGap=8
    //% shim=led::rainbow
    export function rainbow(): void { }

    /**
     * Lights one pixel of the LED matrix (5 x 5 on the Web-bit V2, 7 x 5 on the Fox:bit; x = column, y = row, both from 0).
     * Other boards stop the program with a message.
     * @param x column 0 to 4 (0 to 6 on the Fox:bit), eg: 2
     * @param y row 0 to 4, eg: 2
     * @param color the colour to show
     */
    //% blockId=led_plot_color block="plot x %x|y %y|color %color"
    //% x.min=0 x.max=6 y.min=0 y.max=4
    //% color.shadow=led_colors
    //% weight=55 blockGap=8
    //% shim=led::plotColor
    export function plotColor(x: number, y: number, color: number): void { }

    /**
     * Switches one pixel of the LED matrix off (Web-bit V2 and Fox:bit).
     * @param x column 0 to 4 (0 to 6 on the Fox:bit), eg: 2
     * @param y row 0 to 4, eg: 2
     */
    //% blockId=led_unplot block="unplot x %x|y %y"
    //% x.min=0 x.max=6 y.min=0 y.max=4
    //% weight=54 blockGap=8
    //% shim=led::unplot
    export function unplot(x: number, y: number): void { }

    /**
     * Turns all LEDs off.
     */
    //% blockId=led_clear block="clear LEDs"
    //% weight=50
    //% shim=led::clear
    export function clear(): void { }
}
