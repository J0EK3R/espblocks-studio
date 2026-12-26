// neopixel.ts - blocks for external WS2812 / NeoPixel strips on any free pin.
//
// The three LEDs on the board itself stay in the "LED" category. A strip is an object created
// with `create`; the simulator and the board keep the pixel data, this class only holds an id.
// Colour maths (hue to RGB, brightness scaling) is implemented identically in
// sim/api.ts and runtime/espbits/neopixel.py so that both produce the same trace.

/** Order of the colour bytes on the wire. */
enum NeoPixelColorOrder {
    //% block="GRB (WS2812B)"
    GRB = 1,
    //% block="RGB"
    RGB = 2
}

/**
 * Strips of WS2812 / NeoPixel LEDs on pins of the edge connector.
 */
//% color="#2DA050" weight=85 icon="\uf192" block="NeoPixel"
namespace neopixel {
    /**
     * A NeoPixel strip.
     */
    export class Strip {
        /** Handle of the strip in the simulator / on the board. */
        id: number;

        /**
         * Shows one colour on the whole strip.
         * @param rgb the colour
         */
        //% blockId=neopixel_show_color block="%strip|show color %rgb=led_colors"
        //% weight=100 blockGap=8
        showColor(rgb: number): void { stripFill(this.id, rgb); stripShow(this.id); }

        /**
         * Sets one pixel (use "show" to make it visible).
         * @param pixeloffset which pixel, starting at 0, eg: 0
         * @param rgb the colour
         */
        //% blockId=neopixel_set_pixel_color block="%strip|set pixel color at %pixeloffset|to %rgb=led_colors"
        //% weight=95 blockGap=8
        setPixelColor(pixeloffset: number, rgb: number): void { stripSetPixel(this.id, pixeloffset, rgb); }

        /**
         * Sends the pixel data to the strip.
         */
        //% blockId=neopixel_show block="%strip|show"
        //% weight=90 blockGap=8
        show(): void { stripShow(this.id); }

        /**
         * Turns every pixel off (use "show" to make it visible).
         */
        //% blockId=neopixel_clear block="%strip|clear"
        //% weight=85 blockGap=8
        clear(): void { stripFill(this.id, 0); }

        /**
         * Sets the brightness of the strip (use "show" to apply it).
         * @param brightness 0 (off) to 255 (full), eg: 64
         */
        //% blockId=neopixel_set_brightness block="%strip|set brightness %brightness"
        //% brightness.min=0 brightness.max=255
        //% weight=80 blockGap=8
        setBrightness(brightness: number): void { stripSetBrightness(this.id, brightness); }

        /**
         * Shows a rainbow along the strip.
         * @param startHue first hue 0-360, eg: 1
         * @param endHue last hue 0-360, eg: 360
         */
        //% blockId=neopixel_show_rainbow block="%strip|show rainbow from %startHue|to %endHue"
        //% startHue.min=0 startHue.max=360 endHue.min=0 endHue.max=360
        //% weight=75 blockGap=8
        showRainbow(startHue: number, endHue: number): void { stripRainbow(this.id, startHue, endHue); stripShow(this.id); }

        /**
         * Shows a colour gradient along the strip.
         * @param fromColor colour of the first pixel
         * @param toColor colour of the last pixel
         */
        //% blockId=neopixel_show_gradient block="%strip|show gradient from %fromColor=led_colors|to %toColor=led_colors"
        //% weight=70 blockGap=8
        showGradient(fromColor: number, toColor: number): void { stripGradient(this.id, fromColor, toColor); stripShow(this.id); }

        /**
         * Shifts the pixels towards the end and fills with black (use "show" to apply it).
         * @param offset number of pixels, negative shifts backwards, eg: 1
         */
        //% blockId=neopixel_shift block="%strip|shift pixels by %offset"
        //% weight=65 blockGap=8
        shift(offset: number): void { stripShift(this.id, offset, false); }

        /**
         * Rotates the pixels around the strip (use "show" to apply it).
         * @param offset number of pixels, negative rotates backwards, eg: 1
         */
        //% blockId=neopixel_rotate block="%strip|rotate pixels by %offset"
        //% weight=60
        rotate(offset: number): void { stripShift(this.id, offset, true); }
    }

    /**
     * Creates a NeoPixel strip on a pin. The pin must be free: not a button, the buzzer, the I2C
     * pins or the on-board LED pin, no strapping pin and not input only.
     * @param pin the data pin, eg: DigitalPin.P8
     * @param numleds number of LEDs, 1 to 300, eg: 8
     * @param mode order of the colour bytes
     */
    //% blockId=neopixel_create block="NeoPixel at pin %pin|with %numleds|LEDs as %mode"
    //% numleds.min=1 numleds.max=300
    //% blockSetVariable=strip
    //% weight=110
    export function create(pin: DigitalPin, numleds: number, mode: NeoPixelColorOrder): Strip {
        const strip = new Strip();
        strip.id = stripCreate(pin, numleds, mode);
        return strip;
    }

    //% shim=neopixel::stripFill
    function stripFill(id: number, rgb: number): void { }
    //% shim=neopixel::stripSetPixel
    function stripSetPixel(id: number, index: number, rgb: number): void { }
    //% shim=neopixel::stripShow
    function stripShow(id: number): void { }
    //% shim=neopixel::stripSetBrightness
    function stripSetBrightness(id: number, brightness: number): void { }
    //% shim=neopixel::stripRainbow
    function stripRainbow(id: number, startHue: number, endHue: number): void { }
    //% shim=neopixel::stripGradient
    function stripGradient(id: number, fromColor: number, toColor: number): void { }
    //% shim=neopixel::stripShift
    function stripShift(id: number, offset: number, wrap: boolean): void { }
}
