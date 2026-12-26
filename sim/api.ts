// api.ts - simulator implementation of the block shims (//% shim=ns::fn in libs/*).
// Each function mirrors the Python runtime in runtime/espbits/ and records a hardware
// trace entry so both implementations can be compared by the conformance suite.

/// <reference path="./board.ts" />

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

    export namespace basic {
        /** Clears and writes text, wrapped at 16 characters per line. */
        export function showString(text: string): void {
            oled.clear();
            for (let row = 0; row * espsim.COLS < text.length && row < espsim.ROWS; row++)
                oled.showText(text.substr(row * espsim.COLS, espsim.COLS), 0, row * 8);
        }
        export function showNumber(value: number): void { showString(numToText(value)); }
        export function clearScreen(): void { oled.clear(); }
        export let pause = pxsim.thread.pause;
        export let forever = pxsim.thread.forever;
    }

    export namespace oled {
        export function showText(text: string, x: number, y: number): void {
            board().record("oled.text", x, y, text);
            drawText(text, x, y);
            runtime.queueDisplayUpdate();
        }
        export function showNumber(value: number, x: number, y: number): void { showText(numToText(value), x, y); }
        export function clear(): void {
            board().record("oled.clear");
            board().state.oled.fill(0);
            runtime.queueDisplayUpdate();
        }
        export function drawLine(x1: number, y1: number, x2: number, y2: number): void {
            board().record("oled.line", x1, y1, x2, y2);
            drawLineBuf(x1, y1, x2, y2);
            runtime.queueDisplayUpdate();
        }
        export function drawRect(x: number, y: number, w: number, h: number, fill: boolean): void {
            board().record("oled.rect", x, y, w, h, !!fill);
            for (let i = 0; i < w; i++)
                for (let j = 0; j < h; j++)
                    if (fill || i === 0 || j === 0 || i === w - 1 || j === h - 1) setPx(x + i, y + j, 1);
            runtime.queueDisplayUpdate();
        }
        export function setPixel(x: number, y: number, on: boolean): void {
            board().record("oled.pixel", x, y, !!on);
            setPx(x, y, on ? 1 : 0);
            runtime.queueDisplayUpdate();
        }
        export function invert(on: boolean): void {
            board().record("oled.invert", !!on);
            board().state.oledInvert = !!on;
            runtime.queueDisplayUpdate();
        }
    }

    export namespace led {
        function clamp(v: number): number { return Math.max(0, Math.min(255, Math.round(v))); }
        export function setColor(index: number, color: number): void {
            if (index < 0 || index > 2) return;
            board().record("led.set", index, color);
            board().state.leds[index] = color;
            runtime.queueDisplayUpdate();
        }
        export function showColor(color: number): void { for (let i = 0; i < 3; i++) setColor(i, color); }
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
            board().bus.listen(espsim.ID_TOUCH, pad, handler);
        }
        export function padIsTouched(pad: number): boolean { return !!board().state.pads[pad]; }
        export function onGesture(gesture: number, handler: RefAction): void {
            board().bus.listen(espsim.ID_GESTURE, gesture, handler);
        }
        export function lightLevel(): number { return board().state.light; }
        export function soundLevel(): number { return board().state.sound; }
        export function acceleration(dimension: number): number { return board().state.accel[dimension] || 0; }
        export function rotation(kind: number): number { return 0; }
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
