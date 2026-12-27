// board.ts - the simulated board: owns the State and draws the simulator view
// (own artwork per board: OLED canvas and three RGB LEDs, or the LED matrix of the Web-bit V2 (5x5) and the Fox:bit (7x5);
// buttons, touch pads, buzzer indicator, light/sound sliders, motion buttons).
// The board profile (sim/profiles.ts) is chosen by the hardware package of the project
// (espboard.select, see libs/hw---*/hw.ts) and redraws the view.

/// <reference path="./state.ts" />
/// <reference path="./font.ts" />

namespace pxsim {
    /**
     * The simulator board. One instance exists per simulator run.
     */
    export class Board extends pxsim.BaseBoard {
        bus: pxsim.EventBus;
        /** Delivers Radio packets: the event value is the argument list of the handler (a number, a text, or name + value). */
        radioBus: pxsim.EventBus;
        state = new espsim.State();
        private root: HTMLDivElement;
        private canvas: HTMLCanvasElement | null = null;
        private ledEls: SVGCircleElement[] = [];
        private buzzerEl: SVGElement;
        private audio: AudioContext;
        private osc: OscillatorNode;

        constructor() {
            super();
            // valueToArgs: the event value (e.g. an MQTT message text) is passed to the handler as its argument
            this.bus = new pxsim.EventBus(runtime, this, (value: any) => [value]);
            this.radioBus = new pxsim.EventBus(runtime, this, (value: any) => value);
        }

        /** Records a hardware trace entry (and mirrors it to window.__espTrace). */
        record(...entry: espsim.TraceEntry): void {
            this.state.trace.push(entry);
            (window as any).__espTrace = this.state.trace;
        }

        /** Builds the DOM of the simulator. */
        initAsync(msg: pxsim.SimulatorRunMessage): Promise<void> {
            document.body.innerHTML = "";
            (window as any).__espTrace = this.state.trace = [];
            this.root = document.createElement("div");
            this.root.id = "esp-board";
            this.root.style.cssText = "font:12px sans-serif;padding:6px;box-sizing:border-box;user-select:none";
            document.body.appendChild(this.root);
            this.render();
            return Promise.resolve();
        }

        /** Selects the board profile by id (called by the hardware package of the project) and redraws. */
        selectBoard(id: string): void {
            const profile = espsim.PROFILES[id];
            if (!profile) throw new Error("unknown board: " + id);
            this.state.setProfile(profile);
            if (this.root) this.render();
        }

        /** (Re)builds the DOM of the current board profile and hooks up the inputs. */
        private render(): void {
            const profile = this.state.profile;
            this.root.innerHTML = profile.matrix ? this.matrixBoardSvg() : this.boardSvg();
            this.canvas = null;
            if (profile.hasOled) {
                this.canvas = document.createElement("canvas");
                this.canvas.width = espsim.OLED_W;
                this.canvas.height = espsim.OLED_H;
                this.canvas.id = "esp-oled";
                this.canvas.style.cssText = "width:100%;image-rendering:pixelated;background:#000;border:3px solid #223;border-radius:4px";
                this.root.insertBefore(this.canvas, this.root.firstChild);
            }
            this.root.insertAdjacentHTML("beforeend", this.controlsHtml());
            this.ledEls = [];
            for (let i = 0; i < profile.ledCount; i++) this.ledEls.push(this.root.querySelector("#esp-led" + i) as SVGCircleElement);
            this.buzzerEl = this.root.querySelector("#esp-buzzer") as SVGElement;
            this.wireInputs();
            this.updateView();
        }

        /** SVG artwork (drawn from scratch) of the iot:bit / Matrix-bit: three RGB LEDs, buttons, touch pads, buzzer. */
        private boardSvg(): string {
            return `
<svg id="esp-svg" viewBox="0 0 260 70" style="width:100%;display:block;margin:4px 0">
  <rect x="2" y="2" width="256" height="66" rx="8" fill="#0b4f4a" stroke="#06312e" stroke-width="2"/>
  <circle id="esp-led0" cx="30" cy="20" r="9" fill="#222" stroke="#000"/>
  <circle id="esp-led1" cx="58" cy="20" r="9" fill="#222" stroke="#000"/>
  <circle id="esp-led2" cx="86" cy="20" r="9" fill="#222" stroke="#000"/>
  <g id="esp-btnA" style="cursor:pointer"><circle cx="30" cy="52" r="10" fill="#d8d8d8" stroke="#555"/><text x="30" y="56" font-size="11" text-anchor="middle">A</text></g>
  <g id="esp-btnB" style="cursor:pointer"><circle cx="64" cy="52" r="10" fill="#d8d8d8" stroke="#555"/><text x="64" y="56" font-size="11" text-anchor="middle">B</text></g>
  <g id="esp-buzzer"><circle cx="236" cy="22" r="12" fill="#111" stroke="#666"/><circle cx="236" cy="22" r="4" fill="#444"/></g>
  <text x="236" y="46" font-size="7" fill="#fff" text-anchor="middle">buzzer</text>
  ${this.state.profile.touchLabels.map((l, i) =>
                `<g class="esp-pad" data-pad="${i}" style="cursor:pointer"><rect x="${102 + i * 19}" y="38" width="16" height="22" rx="3" fill="#c9a24a" stroke="#6b5420"/><text x="${110 + i * 19}" y="53" font-size="10" text-anchor="middle">${l}</text></g>`).join("")}
</svg>`;
        }

        /** HTML controls under the artwork; sliders and motion buttons only for the parts the board has. */
        private controlsHtml(): string {
            const p = this.state.profile;
            return `
<div style="display:grid;grid-template-columns:auto 1fr auto;gap:2px 6px;align-items:center">
  <label for="esp-light">light</label><input id="esp-light" type="range" min="0" max="255" value="128"><span id="esp-light-v">128</span>
  ${p.hasSound ? `<label for="esp-sound">sound</label><input id="esp-sound" type="range" min="0" max="255" value="20"><span id="esp-sound-v">20</span>` : ""}
</div>
<div id="esp-ext" style="margin-top:4px;font-size:11px"></div>
<div id="esp-radio" style="display:none;margin-top:4px;font-size:11px">
  <b>Radio</b> <span id="esp-radio-info"></span><br>
  inject: <select id="esp-radio-kind"><option value="number">number</option><option value="string">string</option><option value="value">name = value</option></select>
  <input id="esp-radio-name" size="6" placeholder="name" value="x"> <input id="esp-radio-val" size="8" value="1">
  <button id="esp-radio-inject">receive</button><br>
  <span id="esp-radio-log"></span>
</div>
<div id="esp-dist-row" style="display:none;grid-template-columns:auto 1fr auto;gap:2px 6px;align-items:center">
  <label for="esp-dist">distance (cm)</label><input id="esp-dist" type="range" min="1" max="400" value="20"><span id="esp-dist-v">20</span>
</div>
${p.hasImu ? `<div style="margin-top:4px">
  <button id="esp-shake">shake</button> <button id="esp-tl">tilt left</button> <button id="esp-tr">tilt right</button>
  <button id="esp-up">logo up</button> <button id="esp-down">logo down</button>
</div>` : ""}`;
        }

        /**
         * Artwork of the matrix boards (own drawing, Web-bit V2 5x5 and Fox:bit 7x5): LED matrix drawn from the
         * profile (columns x rows), buttons A / B, buzzer and the touch pads.
         */
        private matrixBoardSvg(): string {
            const [cols, rows] = this.state.profile.matrix;
            const pitch = cols > 5 ? 22 : 25;                       // LED pitch; the panel grows with the column count
            const panelW = cols * pitch + 11, panelH = rows * pitch + 3;
            const boardW = Math.max(260, panelW + 124);
            const panelX = (boardW - panelW) / 2;
            const x0 = panelX + (panelW - cols * pitch) / 2 + pitch / 2, y0 = 22;
            const leds = Array.from({ length: cols * rows }, (_, i) =>
                `<circle id="esp-led${i}" cx="${x0 + (i % cols) * pitch}" cy="${y0 + Math.floor(i / cols) * pitch}" r="${pitch * 0.36}" fill="#222" stroke="#000"/>`).join("");
            const padW = 30, padGap = (boardW - 24 - 6 * padW) / 5;
            const pads = this.state.profile.touchLabels.map((l, i) => {
                const px = 12 + i * (padW + padGap);
                return `<g class="esp-pad" data-pad="${i}" style="cursor:pointer"><rect x="${px}" y="140" width="${padW}" height="24" rx="3" fill="#c9a24a" stroke="#6b5420"/><text x="${px + padW / 2}" y="156" font-size="10" text-anchor="middle">${l}</text></g>`;
            }).join("");
            return `
<svg id="esp-svg" viewBox="0 0 ${boardW} 170" style="width:100%;display:block;margin:4px 0">
  <rect x="2" y="2" width="${boardW - 4}" height="136" rx="8" fill="#12306e" stroke="#0a1b40" stroke-width="2"/>
  <rect x="${panelX}" y="6" width="${panelW}" height="${panelH}" rx="6" fill="#0a1226"/>
  ${leds}
  <g id="esp-btnA" style="cursor:pointer"><circle cx="30" cy="70" r="12" fill="#d8d8d8" stroke="#555"/><text x="30" y="74" font-size="11" text-anchor="middle">A</text></g>
  <g id="esp-btnB" style="cursor:pointer"><circle cx="${boardW - 30}" cy="70" r="12" fill="#d8d8d8" stroke="#555"/><text x="${boardW - 30}" y="74" font-size="11" text-anchor="middle">B</text></g>
  <g id="esp-buzzer"><circle cx="30" cy="22" r="9" fill="#111" stroke="#666"/><circle cx="30" cy="22" r="3" fill="#444"/></g>
  <text x="30" y="42" font-size="7" fill="#fff" text-anchor="middle">buzzer</text>
  ${pads}
</svg>`;
        }

        /** Hooks mouse/touch/keyboard to the simulated inputs. */
        private wireInputs(): void {
            const hold = (el: Element, down: () => void, up: () => void) => {
                el.addEventListener("pointerdown", e => { e.preventDefault(); down(); });
                el.addEventListener("pointerup", up);
                el.addEventListener("pointerleave", up);
            };
            const button = (id: number, sel: string) => {
                const el = this.root.querySelector(sel);
                hold(el, () => this.pressButton(id, true), () => this.pressButton(id, false));
            };
            button(1, "#esp-btnA");
            button(2, "#esp-btnB");
            this.root.querySelectorAll(".esp-pad").forEach(el => {
                const pad = parseInt(el.getAttribute("data-pad"));
                hold(el, () => this.touchPad(pad, true), () => this.touchPad(pad, false));
            });
            const slider = (id: string, set: (v: number) => void) => {
                const el = this.root.querySelector("#" + id) as HTMLInputElement;
                if (!el) return;        // the board has no such control (e.g. no microphone)
                el.addEventListener("input", () => {
                    set(parseInt(el.value));
                    this.root.querySelector("#" + id + "-v").textContent = el.value;
                });
            };
            espsim.wireRadioPanel(this.root, this);
            slider("esp-light", v => this.state.light = v);
            slider("esp-sound", v => this.state.sound = v);
            slider("esp-dist", v => this.state.distance = v);
            if (!this.state.profile.hasImu) return;     // no accelerometer: no motion buttons
            const gesture = (id: string, g: number) =>
                this.root.querySelector(id).addEventListener("click", () => this.bus.queue(espsim.ID_GESTURE, g));
            gesture("#esp-shake", 1); gesture("#esp-tl", 2); gesture("#esp-tr", 3);
            gesture("#esp-up", 4); gesture("#esp-down", 5);
        }

        /** Presses or releases button A (1) / B (2); A+B (3) fires when both are down. */
        pressButton(id: number, down: boolean): void {
            const wasA = this.state.buttons[1], wasB = this.state.buttons[2];
            this.state.buttons[id] = down;
            if (down) {
                this.bus.queue(espsim.ID_BUTTON, id);
                if (this.state.buttons[1] && this.state.buttons[2] && !(wasA && wasB)) this.bus.queue(espsim.ID_BUTTON, 3);
            }
            this.updateView();
        }

        /** Touches or releases a touch pad. */
        touchPad(pad: number, down: boolean): void {
            this.state.pads[pad] = down;
            if (down) this.bus.queue(espsim.ID_TOUCH, pad + 1);     // pad + 1: event value 0 would mean "any pad"
            this.updateView();
        }

        /** Starts (freq > 0) or stops (0) the buzzer, including audible output when possible. */
        setTone(freq: number): void {
            this.state.tone = freq;
            try {
                if (!this.audio) { this.audio = new AudioContext(); }
                if (this.osc) { this.osc.stop(); this.osc = null; }
                if (freq > 0) {
                    this.osc = this.audio.createOscillator();
                    this.osc.frequency.value = freq;
                    const gain = this.audio.createGain();
                    gain.gain.value = 0.05;
                    this.osc.connect(gain).connect(this.audio.destination);
                    this.osc.start();
                }
            } catch (e) { /* audio is optional */ }
            this.runtimeUpdate();
        }

        private runtimeUpdate(): void { runtime && runtime.queueDisplayUpdate(); }

        /** Redraws OLED, LEDs and indicators from the state. */
        updateView(): void {
            if (!this.root || !this.buzzerEl) return;
            if (this.canvas) this.drawOled();
            this.ledEls.forEach((el, i) => {
                const c = this.state.leds[i];
                const k = this.state.brightness / 255;
                const r = Math.round(((c >> 16) & 255) * k), g = Math.round(((c >> 8) & 255) * k), b = Math.round((c & 255) * k);
                el.setAttribute("fill", c ? `rgb(${r},${g},${b})` : "#222");
            });
            this.updateExtPanel();
            this.buzzerEl.setAttribute("opacity", this.state.tone ? "1" : "0.5");
            this.root.querySelectorAll(".esp-pad rect").forEach((el, i) =>
                el.setAttribute("fill", this.state.pads[i] ? "#ffe08a" : "#c9a24a"));
        }

        /** Copies the OLED frame buffer to the canvas. */
        private drawOled(): void {
            const ctx = this.canvas.getContext("2d");
            const img = ctx.createImageData(espsim.OLED_W, espsim.OLED_H);
            for (let i = 0; i < this.state.oled.length; i++) {
                const on = (this.state.oled[i] ? 1 : 0) ^ (this.state.oledInvert ? 1 : 0);
                const v = on ? 235 : 0;
                img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = on ? 255 : 0; img.data[i * 4 + 3] = 255;
            }
            ctx.putImageData(img, 0, 0);
        }

        /**
         * Draws the panel of the extension packages: Super:bit outputs, NeoPixel strips, pin
         * values and WiFi / MQTT state. The panel stays empty until a program uses them.
         */
        private updateExtPanel(): void {
            const s = this.state;
            const rows: string[] = [];
            if (s.superbitUsed) {
                rows.push("<b>Super:bit</b> motors " + s.motors.map((v, i) => `M${i + 1}=${v}`).join(" "));
                rows.push("servos " + s.servos.map((v, i) => v ? `S${i + 1}=${v}` : "").filter(x => x).join(" "));
                rows.push("steppers " + s.stepperAngle.map((a, i) => `B${i + 1}=${a}&deg;${s.stepperBusy[i] ? " (moving)" : ""}`).join(" "));
            }
            s.strips.forEach((strip, i) => {
                const px = strip.shown.map(c => `<span style="display:inline-block;width:9px;height:9px;margin:0 1px 1px 0;background:#${("000000" + c.toString(16)).slice(-6)};border:1px solid #333"></span>`).join("");
                rows.push(`<b>NeoPixel P${strip.pin}</b> ${px}`);
            });
            const pinText = Object.keys(s.pinInfo).map(p => `P${p}: ${s.pinInfo[p as any]}`).join(", ");
            if (pinText) rows.push("<b>Pins</b> " + pinText);
            if (s.wifi || s.mqtt) rows.push(`<b>Network</b> WiFi ${s.wifi ? "connected" : "off"}, MQTT ${s.mqtt ? "connected" : "off"} (simulated)`);
            this.root.querySelector("#esp-ext").innerHTML = rows.join("<br>");
            espsim.updateRadioPanel(this.root, s);
            (this.root.querySelector("#esp-dist-row") as HTMLElement).style.display = s.superbitUsed ? "grid" : "none";
        }

        kill(): void {
            super.kill();
            this.setTone(0);
        }
    }

    /** Throws "no <what> on the <board>" (same text as espbits._board.need) when the board lacks a part. */
    export function need(has: (p: espsim.Profile) => boolean, what: string): void {
        const p = board().state.profile;
        if (!has(p)) throw new Error(`no ${what} on the ${p.title}`);
    }

    /** Installs the board as the simulator's hardware. */
    initCurrentRuntime = () => {
        runtime.board = new Board();
    };

    /** Returns the current board. */
    export function board(): Board {
        return runtime && runtime.board as Board;
    }
}
