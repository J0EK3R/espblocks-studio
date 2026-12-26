// api.ts - simulator implementation of the block shims (//% shim=ns::fn in libs/*).
// Each function mirrors the Python runtime in runtime/espbits/ and records a hardware
// trace entry so both implementations can be compared by the conformance suite.

/// <reference path="./board.ts" />
/// <reference path="./font5.ts" />

namespace pxsim {
    /** Formats a number like the board does: integers without decimals. */
    function numToText(v: number): string {
        return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(12)));
    }

    // ---- OLED drawing primitives on the simulated frame buffer --------------

    function setPx(x: number, y: number, on: number): void {
        const s = board().state;
        x = Math.round(x); y = Math.round(y);
        if (x < 0 || y < 0 || x >= espsim.OLED_W || y >= espsim.OLED_H) return;
        s.oled[y * espsim.OLED_W + x] = on;
    }

    /** Draws text with the 8x8 font; clipped at the screen border like framebuf.text. */
    function drawText(text: string, x: number, y: number): void {
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            const glyph = espsim.FONT[(code >= 32 && code < 128 ? code : 63) - espsim.FONT_FIRST_CHAR];
            for (let col = 0; col < 8; col++)
                for (let row = 0; row < 8; row++)
                    if ((glyph[col] >> row) & 1) setPx(x + i * 8 + col, y + row, 1);
        }
    }

    /** Bresenham line (same as MicroPython framebuf.line). */
    function drawLineBuf(x0: number, y0: number, x1: number, y1: number): void {
        let dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
        let err = dx - dy;
        for (;;) {
            setPx(x0, y0, 1);
            if (x0 === x1 && y0 === y1) break;
            const e2 = 2 * err;
            if (e2 > -dy) { err -= dy; x0 += sx; }
            if (e2 < dx) { err += dx; y0 += sy; }
        }
    }

    // ---- text on the LED matrix (Web-bit V2 5x5, Fox:bit 7x5), mirrors runtime/espbits/matrix.py ----

    const MATRIX_TEXT_COLOR = 0xFF0000;
    const MATRIX_SCROLL_MS = 100;

    /** Column bit masks of a text: 5 columns per character plus a gap column (bit 0 = top row). */
    function matrixColumns(text: string): number[] {
        const out: number[] = [];
        for (const ch of text) {
            const glyph = espsim.GLYPHS5[ch.toUpperCase()] || espsim.UNKNOWN5;
            for (let x = 0; x < 5; x++) {
                let mask = 0;
                for (let y = 0; y < 5; y++) if (glyph.charAt(y * 5 + x) === "#") mask |= 1 << y;
                out.push(mask);
            }
            out.push(0);
        }
        return out;
    }

    /** Shows one column mask per matrix column (bit 0 = top row). */
    function matrixDraw(window: number[]): void {
        const leds = board().state.leds;
        const w = window.length;
        for (let y = 0; y < 5; y++)
            for (let x = 0; x < w; x++) leds[y * w + x] = (window[x] >> y) & 1 ? MATRIX_TEXT_COLOR : 0;
        runtime.queueDisplayUpdate();
    }

    /** Shows a text on the matrix; resolves when the scrolling is done (one character stays static). */
    function matrixShow(text: string, done: () => void): void {
        board().record("matrix.text", text);
        const cols = matrixColumns(text);
        const width = board().state.profile.matrix[0];
        if (Array.from(text).length === 1) {
            // a single character stands still, horizontally centred (the glyph is 5 columns wide)
            const left = Math.floor((width - 5) / 2);
            const window: number[] = [];
            for (let x = 0; x < width; x++) window.push(x >= left && x < left + 5 ? cols[x - left] : 0);
            matrixDraw(window); done(); return;
        }
        let offset = 0;
        const step = () => {
            if (offset >= cols.length + width) { done(); return; }
            const window: number[] = [];
            for (let x = 0; x < width; x++) { const i = offset - (width - 1) + x; window.push(i >= 0 && i < cols.length ? cols[i] : 0); }
            matrixDraw(window);
            offset++;
            setTimeout(step, MATRIX_SCROLL_MS);
        };
        step();
    }

    export namespace basic {
        /**
         * Clears and writes text, wrapped at 16 characters per line; on the matrix board the text
         * scrolls over the LED matrix and the call returns when it is done (a blocking shim).
         */
        export function showString(text: string): void {
            const resume = getResume();
            if (board().state.profile.matrix) { matrixShow(text, () => resume()); return; }
            oled.clear();
            for (let row = 0; row * espsim.COLS < text.length && row < espsim.ROWS; row++)
                oled.showText(text.substr(row * espsim.COLS, espsim.COLS), 0, row * 8);
            resume();
        }
        export function showNumber(value: number): void { showString(numToText(value)); }
        export function clearScreen(): void {
            if (board().state.profile.matrix) {
                board().record("matrix.clear");
                board().state.leds.fill(0);
                runtime.queueDisplayUpdate();
                return;
            }
            oled.clear();
        }
        export let pause = pxsim.thread.pause;
        export let forever = pxsim.thread.forever;
    }

    /** Selects the board profile (the hw--- package of the project calls it before the program starts). */
    export namespace espboard {
        export function select(id: string): void { board().selectBoard(id); }
    }

    export namespace oled {
        export function showText(text: string, x: number, y: number): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.text", x, y, text);
            drawText(text, x, y);
            runtime.queueDisplayUpdate();
        }
        export function showNumber(value: number, x: number, y: number): void { showText(numToText(value), x, y); }
        export function clear(): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.clear");
            board().state.oled.fill(0);
            runtime.queueDisplayUpdate();
        }
        export function drawLine(x1: number, y1: number, x2: number, y2: number): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.line", x1, y1, x2, y2);
            drawLineBuf(x1, y1, x2, y2);
            runtime.queueDisplayUpdate();
        }
        export function drawRect(x: number, y: number, w: number, h: number, fill: boolean): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.rect", x, y, w, h, !!fill);
            for (let i = 0; i < w; i++)
                for (let j = 0; j < h; j++)
                    if (fill || i === 0 || j === 0 || i === w - 1 || j === h - 1) setPx(x + i, y + j, 1);
            runtime.queueDisplayUpdate();
        }
        export function setPixel(x: number, y: number, on: boolean): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.pixel", x, y, !!on);
            setPx(x, y, on ? 1 : 0);
            runtime.queueDisplayUpdate();
        }
        export function invert(on: boolean): void {
            need(p => p.hasOled, "OLED");
            board().record("oled.invert", !!on);
            board().state.oledInvert = !!on;
            runtime.queueDisplayUpdate();
        }
    }

    export namespace led {
        function clamp(v: number): number { return Math.max(0, Math.min(255, Math.round(v))); }
        export function setColor(index: number, color: number): void {
            if (index < 0 || index >= board().state.leds.length) return;
            board().record("led.set", index, color);
            board().state.leds[index] = color;
            runtime.queueDisplayUpdate();
        }
        export function showColor(color: number): void { for (let i = 0; i < board().state.leds.length; i++) setColor(i, color); }
        /** Index of matrix position (x, y); same errors as espbits.led._check_xy. */
        function matrixIndex(x: number, y: number): number {
            need(p => !!p.matrix, "LED matrix");
            const [cols, rows] = board().state.profile.matrix;
            x = Math.trunc(x); y = Math.trunc(y);
            if (x < 0 || y < 0 || x >= cols || y >= rows) throw new Error(`LED position (${x}, ${y}) is outside the ${cols}x${rows} matrix`);
            return y * cols + x;
        }
        export function plotColor(x: number, y: number, color: number): void {
            const i = matrixIndex(x, y);
            board().record("led.plot", Math.trunc(x), Math.trunc(y), Math.trunc(color));
            board().state.leds[i] = Math.trunc(color);
            runtime.queueDisplayUpdate();
        }
        export function unplot(x: number, y: number): void {
            const i = matrixIndex(x, y);
            board().record("led.plot", Math.trunc(x), Math.trunc(y), 0);
            board().state.leds[i] = 0;
            runtime.queueDisplayUpdate();
        }
        export function rgb(r: number, g: number, b: number): number {
            return (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
        }
        export function setBrightness(b: number): void {
            board().record("led.brightness", clamp(b));
            board().state.brightness = clamp(b);
            runtime.queueDisplayUpdate();
        }
        export function rainbow(): void {
            setColor(0, 0xFF0000); setColor(1, 0x00FF00); setColor(2, 0x0000FF);
        }
        export function clear(): void { showColor(0); }
    }

    export namespace input {
        export function onButtonPressed(button: number, handler: RefAction): void {
            board().bus.listen(espsim.ID_BUTTON, button, handler);
        }
        export function buttonIsPressed(button: number): boolean {
            const s = board().state.buttons;
            return button === 3 ? !!(s[1] && s[2]) : !!s[button];
        }
        export function onPadTouched(pad: number, handler: RefAction): void {
            // event value 0 means "any event" in the PXT event bus: use pad + 1 so that pad P (0) only fires for itself
            board().bus.listen(espsim.ID_TOUCH, pad + 1, handler);
        }
        export function padIsTouched(pad: number): boolean { return !!board().state.pads[pad]; }
        export function onGesture(gesture: number, handler: RefAction): void {
            need(p => p.hasImu, "accelerometer");
            board().bus.listen(espsim.ID_GESTURE, gesture, handler);
        }
        export function lightLevel(): number { return board().state.light; }
        export function soundLevel(): number { need(p => p.hasSound, "microphone"); return board().state.sound; }
        export function acceleration(dimension: number): number {
            need(p => p.hasImu, "accelerometer");
            return board().state.accel[dimension] || 0;
        }
        export function rotation(kind: number): number { need(p => p.hasImu, "accelerometer"); return 0; }
    }

    export namespace music {
        /** Duration of the tone in the simulator is wall-clock like on the board. */
        export function playTone(frequency: number, ms: number): void {
            board().record("tone", frequency, ms);
            board().setTone(frequency);
            thread.pause(ms);
            board().setTone(0);
        }
        export function ringTone(frequency: number): void {
            board().record("ring", frequency);
            board().setTone(frequency);
        }
        export function rest(ms: number): void {
            board().record("rest", ms);
            board().setTone(0);
            thread.pause(ms);
        }
        export function stopAllSounds(): void {
            board().record("stop");
            board().setTone(0);
        }
        /** Melodies as [frequency, beats] pairs; the same table lives in runtime/espbits/music.py. */
        export const MELODIES: number[][][] = [
            [[262, 1], [262, 1], [262, 1], [208, 4]],
            [[330, 1], [330, 1], [349, 1], [392, 1]],
            [[392, 1], [494, 1], [587, 2]],
            [[587, 1], [494, 1], [392, 2]]
        ];
        let tempoBpm = 120;
        /**
         * Plays a melody. A blocking shim may only call getResume() once, so the notes are
         * chained with timeouts instead of calling thread.pause() repeatedly.
         */
        export function playMelody(melody: number): void {
            const notes = MELODIES[melody] || [];
            const beatMs = 60000 / tempoBpm;
            const resume = getResume();
            let i = 0;
            const next = () => {
                if (i >= notes.length) { board().setTone(0); resume(); return; }
                const n = notes[i++];
                const ms = Math.round(beatMs * n[1] / 4);
                board().record("tone", n[0], ms);
                board().setTone(n[0]);
                setTimeout(() => { board().setTone(0); next(); }, ms);
            };
            next();
        }
        export function setTempo(bpm: number): void { tempoBpm = bpm; }
        export function tempo(): number { return tempoBpm; }
    }

    export namespace control {
        export function millis(): number { return Math.floor(runtime.runningTime()); }
        export function reset(): void { runtime.restart(); }
        export function inBackground(body: RefAction): void { thread.runInBackground(body); }
    }

    export namespace serial {
        export function writeLine(text: string): void {
            board().record("serial", text);
            board().writeSerial(text + "\n");
        }
        export function writeValue(name: string, value: number): void { writeLine(name + ":" + numToText(value)); }
    }

    export namespace console {
        export function log(text: string): void {
            board().record("console", text);
            board().writeSerial(text + "\n");
        }
    }
}
