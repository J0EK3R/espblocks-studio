// state.ts - state of the simulated iot:bit style board and the hardware trace.
//
// Every observable hardware action (OLED drawing, LED colours, buzzer tones, serial
// text) is recorded as a trace entry [kind, ...args]. The runtime tests on the Python
// side record the same entries, which lets the conformance suite compare both.

/// <reference path="../node_modules/pxt-core/built/pxtsim.d.ts" />

namespace espsim {
    /** Event source ids used with pxsim.EventBus. */
    export const ID_BUTTON = 1;
    export const ID_TOUCH = 2;
    export const ID_GESTURE = 3;

    /** OLED size in pixels. */
    export const OLED_W = 128;
    export const OLED_H = 64;
    /** Characters per line / lines on the OLED with the 8x8 font. */
    export const COLS = 16;
    export const ROWS = 8;

    /** One trace entry: kind followed by arguments. */
    export type TraceEntry = (string | number | boolean)[];

    /**
     * The complete simulated hardware state. The view reads it, the API writes it.
     */
    export class State {
        /** OLED frame buffer, one byte per pixel (0 or 1). */
        oled = new Uint8Array(OLED_W * OLED_H);
        oledInvert = false;
        /** Colours of the three RGB LEDs as 0xRRGGBB. */
        leds = [0, 0, 0];
        /** LED global brightness 0..255. */
        brightness = 255;
        /** Currently ringing buzzer frequency in Hz, 0 when silent. */
        tone = 0;
        tempo = 120;
        /** Pressed state of buttons A (1) and B (2). */
        buttons: { [id: number]: boolean } = {};
        pads: boolean[] = [false, false, false, false, false, false];
        light = 128;
        sound = 20;
        accel = [0, 0, 1024];
        /** Hardware trace, also exposed as window.__espTrace for tests. */
        trace: TraceEntry[] = [];
    }
}
