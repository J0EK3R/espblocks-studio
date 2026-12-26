// ext.ts - simulator implementation of the extension packages: pins, superbit, neopixel,
// wifi and mqtt (the shims declared in libs/pins, libs/superbit, libs/neopixel, libs/iot).
//
// Each function mirrors the Python runtime (runtime/espbits/{pins,superbit,neopixel,wifi,mqtt}.py)
// and records the same hardware trace entries. Motors, servos and steppers only update the
// state shown in the simulator panel; WiFi and MQTT are simulated (MQTT loops published
// messages back to the matching subscriptions) and write their activity to the console.

/// <reference path="./board.ts" />

namespace pxsim {
    // ---- pin safety rules (same rules as espbits.pins.resolve; the tables come from sim/profiles.ts) ----

    /** Throws the same error as espbits.pins.resolve() when the pin cannot be used as `need` ("in", "adc" or "out"). */
    function checkPin(edge: number, need: string): void {
        const p = board().state.profile;
        const gpio = p.edge[edge];
        if (gpio === undefined) throw new Error(`pin P${edge} is not connected on this board`);
        const reserved = p.reserved[gpio];
        if (reserved && !(need !== "out" && reserved[1])) throw new Error(`pin P${edge} is used by the ${reserved[0]}`);
        if (need === "out" && p.inputOnly.indexOf(gpio) >= 0) throw new Error(`pin P${edge} is input only and cannot be an output`);
        if (need === "out" && p.strapping.indexOf(gpio) >= 0 && p.strappingOutOk.indexOf(gpio) < 0)
            throw new Error(`pin P${edge} is a boot strapping pin (GPIO${gpio}) and is not used as an output`);
        if (need === "adc" && p.adcPins.indexOf(gpio) < 0) {
            // ADC2 pins work until the WiFi station interface is switched on (WiFi connect or Radio blocks; same rule and
            // wording as espbits.pins, which asks WLAN(STA_IF).active())
            if (p.adc2Pins.indexOf(gpio) < 0) throw new Error(`pin P${edge} has no analog input that works with WiFi (ADC1)`);
            if (board().state.wifiStarted)
                throw new Error(`pin P${edge} (GPIO${gpio}) is on ADC2, which does not work while WiFi is on; use an ADC1 pin or stop WiFi`);
        }
    }

    function clampNum(v: number, lo: number, hi: number): number { return v < lo ? lo : v > hi ? hi : v; }

    export namespace pins {
        function note(pin: number, text: string): void {
            board().state.pinInfo[pin] = text;
            runtime.queueDisplayUpdate();
        }
        export function digitalWritePin(name: number, value: number): void {
            checkPin(name, "out");
            const v = value ? 1 : 0;
            board().record("pin.write", name, v);
            note(name, "out " + v);
        }
        export function digitalReadPin(name: number): number {
            checkPin(name, "in");
            const info = board().state.pinInfo[name];
            return info === "out 1" ? 1 : 0;
        }
        /** The light / sound edge pin of the board shows the slider, all other pins read 0. */
        export function analogReadPin(name: number): number {
            checkPin(name, "adc");
            const p = board().state.profile;
            const level = name === p.lightEdge ? board().state.light : name === p.soundEdge ? board().state.sound : 0;
            return Math.floor(level * 1023 / 255);
        }
        export function analogWritePin(name: number, value: number): void {
            checkPin(name, "out");
            const v = Math.floor(clampNum(value, 0, 1023));
            board().record("pin.pwm", name, v);
            note(name, "pwm " + v);
        }
        export function servoWritePin(name: number, value: number): void {
            checkPin(name, "out");
            const a = Math.floor(clampNum(value, 0, 180));
            board().record("pin.servo", name, a);
            note(name, "servo " + a);
        }
    }

    export namespace superbit {
        /** Stepper time per full turn (ms), same as the board. */
        const MS_PER_TURN = 10240;
        /** Sensor ports: port number -> [trigger pin, echo pin]. */
        const PORTS: { [port: number]: number[] } = { 1: [4, 6], 2: [1, 2], 3: [0, 3], 4: [10, 9], 5: [7, 8], 6: [5, 11] };

        function used(): espsim.State {
            const s = board().state;
            s.superbitUsed = true;
            return s;
        }
        function checkMotor(m: number): void { if (m < 1 || m > 4) throw new Error("motor must be M1..M4"); }
        function checkServo(s: number): void { if (s < 1 || s > 8) throw new Error("servo must be S1..S8"); }

        export function motorRun(motor: number, speed: number): void {
            motor = Math.trunc(motor); checkMotor(motor);
            const v = clampNum(Math.trunc(speed), -255, 255);
            board().record("sb.motor", motor, v);
            used().motors[motor - 1] = v;
            runtime.queueDisplayUpdate();
        }
        export function motorRunDual(m1: number, s1: number, m2: number, s2: number): void {
            motorRun(m1, s1);
            motorRun(m2, s2);
        }
        export function motorStop(motor: number): void { motorRun(motor, 0); }
        export function motorStopAll(): void {
            board().record("sb.motor_stop_all");
            used().motors = [0, 0, 0, 0];
            used().stepperBusy = [false, false];
            runtime.queueDisplayUpdate();
        }
        export function servo(servo: number, angle: number): void {
            checkServo(servo);
            const a = Math.trunc(clampNum(angle, 0, 180));
            board().record("sb.servo", Math.trunc(servo), a);
            used().servos[servo - 1] = String(a);
            runtime.queueDisplayUpdate();
        }
        export function servo270(servo: number, angle: number): void {
            checkServo(servo);
            const a = Math.trunc(clampNum(angle, 0, 270));
            board().record("sb.servo", Math.trunc(servo), a);
            used().servos[servo - 1] = String(a);
            runtime.queueDisplayUpdate();
        }
        export function servo360(servo: number, direction: number, speed: number): void {
            checkServo(servo);
            const v = Math.trunc(clampNum(speed, 0, 90));
            board().record("sb.servo360", Math.trunc(servo), Math.trunc(direction), v);
            used().servos[servo - 1] = direction === 3 ? "stop" : (direction === 1 ? "fwd " : "rev ") + v;
            runtime.queueDisplayUpdate();
        }
        export function servoOff(servo: number): void {
            checkServo(servo);
            board().record("sb.servo_off", Math.trunc(servo));
            used().servos[servo - 1] = "";
            runtime.queueDisplayUpdate();
        }

        /** Milliseconds a move of `degrees` takes. */
        function stepperMs(degrees: number): number {
            if (degrees !== degrees || Math.abs(degrees) > 360000) throw new Error("stepper angle out of range");
            return Math.max(1, Math.floor(MS_PER_TURN * Math.abs(degrees) / 360 + 0.5));
        }
        /** Waits `ms` without blocking the page; `done` runs just before the program continues. */
        function waitThen(ms: number, done: () => void): void {
            const resume = getResume();
            setTimeout(() => { done(); resume(); }, ms);
        }
        export function stepperDegree(stepper: number, degrees: number): void {
            if (degrees === 0) return;
            if (stepper < 1 || stepper > 2) throw new Error("stepper must be B1 or B2");
            const ms = stepperMs(degrees);
            board().record("sb.stepper", Math.trunc(stepper), degrees);
            const s = used();
            s.stepperBusy[stepper - 1] = true;
            runtime.queueDisplayUpdate();
            waitThen(ms, () => {
                s.stepperBusy[stepper - 1] = false;
                s.stepperAngle[stepper - 1] += degrees;
                runtime.queueDisplayUpdate();
            });
        }
        export function stepperTurn(stepper: number, turns: number): void { stepperDegree(stepper, turns); }
        export function stepperDual(d1: number, d2: number): void {
            if (d1 === 0 && d2 === 0) return;
            const ms = Math.max(d1 === 0 ? 0 : stepperMs(d1), d2 === 0 ? 0 : stepperMs(d2));
            board().record("sb.stepper_dual", d1, d2);
            const s = used();
            s.stepperBusy = [d1 !== 0, d2 !== 0];
            runtime.queueDisplayUpdate();
            waitThen(ms, () => {
                s.stepperBusy = [false, false];
                s.stepperAngle[0] += d1;
                s.stepperAngle[1] += d2;
                runtime.queueDisplayUpdate();
            });
        }
        export function ultrasonic(port: number): number {
            const p = PORTS[Math.trunc(port)];
            checkPin(p[0], "out");
            checkPin(p[1], "in");
            const cm = used().distance;
            board().record("sb.ultrasonic", Math.trunc(port), cm);
            return cm;
        }
    }

    export namespace neopixel {
        const GRB = 1;
        function strip(id: number): espsim.StripState { return board().state.strips[id]; }
        function round(v: number): number { return Math.floor(v + 0.5); }

        /** Full saturation, half lightness colour of a hue in degrees (same arithmetic as the runtime). */
        function hueToRgb(hue: number): number {
            hue = ((hue % 360) + 360) % 360;
            const sector = Math.floor(hue / 60);
            const ramp = round((1 - Math.abs((hue / 60) % 2 - 1)) * 255);
            const values = [255, ramp, 0];
            const map = [[0, 1, 2], [1, 0, 2], [2, 0, 1], [2, 1, 0], [1, 2, 0], [0, 2, 1]][sector];
            return (values[map[0]] << 16) | (values[map[1]] << 8) | values[map[2]];
        }

        export function stripCreate(pin: number, numleds: number, mode: number): number {
            if (numleds < 1 || numleds > 300) throw new Error("a NeoPixel strip has 1..300 LEDs");
            checkPin(pin, "out");
            const n = Math.trunc(numleds);
            board().state.strips.push({ pin, colors: new Array(n).fill(0), shown: new Array(n).fill(0), brightness: 255 });
            runtime.queueDisplayUpdate();
            return board().state.strips.length - 1;
        }
        export function stripFill(id: number, rgb: number): void {
            const s = strip(id);
            s.colors = new Array(s.colors.length).fill(rgb & 0xFFFFFF);
        }
        export function stripSetPixel(id: number, index: number, rgb: number): void {
            const s = strip(id);
            index = Math.trunc(index);
            if (index >= 0 && index < s.colors.length) s.colors[index] = rgb & 0xFFFFFF;
        }
        export function stripShow(id: number): void {
            const s = strip(id), k = s.brightness;
            s.shown = s.colors.map(c =>
                (Math.floor(((c >> 16) & 255) * k / 255) << 16) | (Math.floor(((c >> 8) & 255) * k / 255) << 8) | Math.floor((c & 255) * k / 255));
            board().record("np.show", s.pin, s.shown.length, s.shown.map(c => ("000000" + c.toString(16)).slice(-6)).join(","));
            runtime.queueDisplayUpdate();
        }
        export function stripSetBrightness(id: number, brightness: number): void {
            strip(id).brightness = brightness < 0 ? 0 : brightness > 255 ? 255 : round(brightness);
        }
        export function stripRainbow(id: number, startHue: number, endHue: number): void {
            const s = strip(id), n = s.colors.length;
            s.colors = s.colors.map((_, i) => hueToRgb(startHue + (endHue - startHue) * i / n));
        }
        export function stripGradient(id: number, fromColor: number, toColor: number): void {
            const s = strip(id), n = s.colors.length, last = n - 1;
            s.colors = s.colors.map((_, i) => {
                const t = last ? i / last : 0;
                let out = 0;
                for (const sh of [16, 8, 0]) {
                    const a = (fromColor >> sh) & 255, b = (toColor >> sh) & 255;
                    out |= round(a + (b - a) * t) << sh;
                }
                return out;
            });
        }
        export function stripShift(id: number, offset: number, wrap: boolean): void {
            const s = strip(id), n = s.colors.length;
            offset = Math.trunc(offset);
            const out = new Array(n).fill(0);
            for (let i = 0; i < n; i++) {
                const j = wrap ? (((i + offset) % n) + n) % n : i + offset;
                if (j >= 0 && j < n) out[j] = s.colors[i];
            }
            s.colors = out;
        }
    }

    export namespace wifi {
        const SIM_IP = "192.168.0.100";
        export function connect(ssid: string, password: string): boolean {
            board().record("wifi.connect", ssid);
            board().state.wifi = true;
            board().state.wifiStarted = true;
            board().writeSerial(`WiFi (simulated): connected to "${ssid}", IP ${SIM_IP}\n`);
            runtime.queueDisplayUpdate();
            return true;
        }
        export function isConnected(): boolean { return board().state.wifi; }
        export function ipAddress(): string { return board().state.wifi ? SIM_IP : ""; }
        export function rssi(): number { return board().state.wifi ? -55 : 0; }
        export function httpGet(url: string): string {
            board().record("wifi.http_get", url);
            board().writeSerial("WiFi (simulated): HTTP get " + url + " returns an empty page\n");
            return "";
        }
        export function disconnect(): void {
            board().state.wifi = false;
            runtime.queueDisplayUpdate();
        }
    }

    export namespace mqtt {
        /** MQTT topic filter match with + and # (same as espbits.mqtt.matches). */
        function matches(filter: string, topic: string): boolean {
            const f = filter.split("/"), t = topic.split("/");
            for (let i = 0; i < f.length; i++) {
                if (f[i] === "#") return true;
                if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
            }
            return f.length === t.length;
        }
        export function setLastWill(topic: string, message: string): void { /* the simulated broker never drops us */ }
        export function connect(host: string, port: number, clientId: string): boolean {
            board().record("mqtt.connect", host, Math.trunc(port), clientId);
            const ok = board().state.wifi;
            board().state.mqtt = ok;
            board().writeSerial(ok ? `MQTT (simulated): connected to ${host}:${port} as ${clientId}\n`
                : "MQTT (simulated): no WiFi, not connected\n");
            runtime.queueDisplayUpdate();
            return ok;
        }
        export function isConnected(): boolean { return board().state.mqtt; }
        /** Published messages are looped back to the matching subscriptions of this program. */
        export function publish(topic: string, message: string): void {
            board().record("mqtt.publish", topic, message);
            if (!board().state.mqtt) {
                board().writeSerial("MQTT (simulated): not connected, message dropped\n");
                return;
            }
            board().writeSerial(`MQTT (simulated): publish ${topic} = ${message}\n`);
            board().state.mqttSubs.forEach((sub, i) => {
                if (matches(sub.topic, topic)) board().bus.queue(espsim.ID_MQTT, i, message);
            });
        }
        export function onMessage(topic: string, handler: RefAction): void {
            const index = board().state.mqttSubs.length;
            board().state.mqttSubs.push({ topic });
            board().bus.listen(espsim.ID_MQTT, index, handler);
        }
        export function disconnect(): void {
            board().state.mqtt = false;
            runtime.queueDisplayUpdate();
        }
    }
}
