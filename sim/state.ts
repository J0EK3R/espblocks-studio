// state.ts - state of the simulated iot:bit style board and the hardware trace.
//
// Every observable hardware action (OLED drawing, LED colours, buzzer tones, serial
// text) is recorded as a trace entry [kind, ...args]. The runtime tests on the Python
// side record the same entries, which lets the conformance suite compare both.

/// <reference path="../node_modules/pxt-core/built/pxtsim.d.ts" />
/// <reference path="./profiles.ts" />

namespace espsim {
    /** Event source ids used with pxsim.EventBus. */
    export const ID_BUTTON = 1;
    export const ID_TOUCH = 2;
    export const ID_GESTURE = 3;
    export const ID_MQTT = 4;
    export const ID_RADIO = 5;

    /** OLED size in pixels. */
    export const OLED_W = 128;
    export const OLED_H = 64;
    /** Characters per line / lines on the OLED with the 8x8 font. */
    export const COLS = 16;
    export const ROWS = 8;

    /** One external NeoPixel strip of the simulated board. */
    export interface StripState {
        /** Edge pin the strip is connected to. */
        pin: number;
        /** Colours (0xRRGGBB) before brightness; "show" copies them to `shown`. */
        colors: number[];
        /** Colours as sent to the strip (brightness applied), what the view draws. */
        shown: number[];
        brightness: number;
    }

    /** One MQTT subscription of the simulated board. */
    export interface MqttSub {
        topic: string;
    }

    /** One trace entry: kind followed by arguments. */
    export type TraceEntry = (string | number | boolean)[];

    /**
     * The complete simulated hardware state. The view reads it, the API writes it.
     */
    export class State {
        /** OLED frame buffer, one byte per pixel (0 or 1). */
        oled = new Uint8Array(OLED_W * OLED_H);
        oledInvert = false;
        /** Profile of the simulated board (see profiles.ts). */
        profile: Profile = PROFILES[DEFAULT_PROFILE];
        /** Colours of the RGB LEDs (three, or 25 on the matrix board) as 0xRRGGBB. */
        leds = [0, 0, 0];
        /** LED global brightness 0..255. */
        brightness = PROFILES[DEFAULT_PROFILE].ledBrightness;
        /** Currently ringing buzzer frequency in Hz, 0 when silent. */
        tone = 0;
        tempo = 120;
        /** Pressed state of buttons A (1) and B (2). */
        buttons: { [id: number]: boolean } = {};
        pads: boolean[] = [false, false, false, false, false, false];
        light = 128;
        sound = 20;
        accel = [0, 0, 1024];
        /** Super:bit extension: DC motor speeds M1..M4 (-255..255). */
        motors = [0, 0, 0, 0];
        /** Super:bit servo state S1..S8: angle, "spin f/r/s" text or "" when off. */
        servos: string[] = ["", "", "", "", "", "", "", ""];
        /** Super:bit steppers: accumulated angle in degrees and whether the coils are energised. */
        stepperAngle = [0, 0];
        stepperBusy = [false, false];
        /** Distance (cm) the simulated ultrasonic module reports. */
        distance = 20;
        /** True once a block of the Super:bit extension ran (the view shows its panel). */
        superbitUsed = false;
        /** Levels / duty values written to edge pins: pin -> text. */
        pinInfo: { [pin: number]: string } = {};
        /** External NeoPixel strips by id. */
        strips: StripState[] = [];
        wifi = false;
        /**
         * True once the WiFi station interface was switched on (WiFi connect or any Radio block) and stays true until the
         * program restarts, like `network.WLAN(STA_IF).active()` in the runtime: this is what blocks the ADC2 pins.
         */
        wifiStarted = false;
        mqtt = false;
        /** Radio blocks (sim/radio.ts): settings, the last packets and the properties of the last received one. */
        radio = {
            used: false, group: 0, channel: 1, power: 7, sendSerial: false,
            /** The last received packet's properties: signal strength (dBm), serial number, time. */
            last: [0, 0, 0] as number[],
            /** Display lines of the last sent / received packets. */
            sent: "", received: ""
        };
        mqttSubs: MqttSub[] = [];
        /** Switches to another board: resets the LED array and the brightness to the board's values. */
        setProfile(profile: Profile): void {
            this.profile = profile;
            this.leds = new Array(profile.ledCount).fill(0);
            this.brightness = profile.ledBrightness;
        }
        /** Hardware trace, also exposed as window.__espTrace for tests. */
        trace: TraceEntry[] = [];
    }
}
