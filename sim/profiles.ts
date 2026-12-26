// profiles.ts - hardware profiles of the supported boards for the simulator.
//
// Mirrors the pin tables of the runtime (runtime/espbits/boards/<id>.py): what the board has,
// the edge pin -> GPIO map and the pin safety rules. The conformance programs for each board
// (test/conformance/programs/*.script.json "board") keep both sides in sync.

namespace espsim {
    /** Everything the simulator needs to know about one board. */
    export interface Profile {
        id: string;
        /** Name used in error messages (same as TITLE in the Python table). */
        title: string;
        hasOled: boolean;
        hasSound: boolean;
        hasImu: boolean;
        /** [columns, rows] of an LED matrix, null for boards with individual RGB LEDs. */
        matrix: number[] | null;
        ledCount: number;
        /** Initial LED brightness 0..255. */
        ledBrightness: number;
        /** Edge pin -> GPIO. */
        edge: { [pin: number]: number };
        inputOnly: number[];
        strapping: number[];
        /** Strapping GPIOs that may still be outputs on this board (empty = none). */
        strappingOutOk: number[];
        /** GPIOs on ADC2: analog input only while WiFi is off (empty = the board has no such rule). */
        adc2Pins: number[];
        /** GPIOs whose analog input works with WiFi. */
        adcPins: number[];
        /** gpio -> [owner, may be read as input]. */
        reserved: { [gpio: number]: [string, boolean] };
        /** Labels of the six touch blocks (P, Y, T, H, O, N on the iot:bit style boards). */
        touchLabels: string[];
        /** Edge pins whose analog reading follows the light / sound slider (null = none). */
        lightEdge: number | null;
        soundEdge: number | null;
    }

    /** iot:bit and Matrix-bit share the mPython reference wiring. */
    const MPYTHON_EDGE: { [pin: number]: number } = {
        0: 33, 1: 32, 2: 35, 3: 34, 4: 39, 5: 0, 6: 16, 7: 17, 8: 26, 9: 25, 10: 36,
        11: 2, 13: 18, 14: 19, 15: 21, 16: 5, 19: 22, 20: 23
    };
    const MPYTHON_RESERVED: { [gpio: number]: [string, boolean] } = {
        0: ["button A", true], 2: ["button B", true], 16: ["buzzer", false], 17: ["on-board RGB LEDs", false],
        22: ["I2C SCL", false], 23: ["I2C SDA", false], 39: ["light sensor", true], 36: ["microphone", true]
    };
    const MPYTHON_TOUCH = ["P", "Y", "T", "H", "O", "N"];

    export const PROFILES: { [id: string]: Profile } = {
        iotbit: {
            id: "iotbit", title: "iot:bit", hasOled: true, hasSound: true, hasImu: true, matrix: null,
            ledCount: 3, ledBrightness: 255, edge: MPYTHON_EDGE, inputOnly: [34, 35, 36, 37, 38, 39],
            strapping: [0, 2, 12, 15], strappingOutOk: [], adc2Pins: [], adcPins: [32, 33, 34, 35, 36, 37, 38, 39], reserved: MPYTHON_RESERVED,
            touchLabels: MPYTHON_TOUCH, lightEdge: 4, soundEdge: 10
        },
        matrixbit: {
            id: "matrixbit", title: "Matrix-bit", hasOled: true, hasSound: true, hasImu: true, matrix: null,
            ledCount: 3, ledBrightness: 255, edge: MPYTHON_EDGE, inputOnly: [34, 35, 36, 37, 38, 39],
            strapping: [0, 2, 12, 15], strappingOutOk: [], adc2Pins: [], adcPins: [32, 33, 34, 35, 36, 37, 38, 39], reserved: MPYTHON_RESERVED,
            touchLabels: MPYTHON_TOUCH, lightEdge: 4, soundEdge: 10
        },
        webbitv2: {
            id: "webbitv2", title: "Web-bit V2", hasOled: false, hasSound: false, hasImu: false, matrix: [5, 5],
            ledCount: 25, ledBrightness: 40,
            edge: { 0: 17, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 21, 13: 36, 14: 37, 15: 35, 16: 34, 19: 16, 20: 15 },
            inputOnly: [46], strapping: [0, 45, 46], strappingOutOk: [], adc2Pins: [], adcPins: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
            reserved: {
                17: ["buzzer", false], 18: ["on-board LED matrix", false], 16: ["I2C SCL", false], 15: ["I2C SDA", false],
                38: ["button A", true], 33: ["button B", true], 14: ["thermistor", true],
                12: ["left light sensor", true], 13: ["right light sensor", true]
            },
            touchLabels: ["P1", "P2", "P3", "P4", "P5", "P6"], lightEdge: null, soundEdge: null
        },
        // Keyestudio Fox:bit (docs/pins-foxbit.md). Every number is UNVERIFIED on hardware, like the Python table.
        foxbit: {
            id: "foxbit", title: "Fox:bit", hasOled: false, hasSound: true, hasImu: true, matrix: [7, 5],
            ledCount: 35, ledBrightness: 40,
            edge: { 0: 12, 1: 14, 2: 32, 3: 13, 4: 27, 5: 0, 6: 2, 7: 25, 8: 17, 9: 16, 10: 26, 11: 4, 12: 15, 13: 18, 14: 19, 15: 23, 16: 5, 19: 22, 20: 21 },
            inputOnly: [34, 35, 36, 37, 38, 39], strapping: [0, 2, 12, 15, 5], strappingOutOk: [12, 2, 15, 5],
            adcPins: [32, 33, 34, 35, 36, 37, 38, 39], adc2Pins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27],
            reserved: {
                0: ["button A", true], 4: ["button B", true], 27: ["touch pad", true], 13: ["on-board LED matrix", false],
                33: ["buzzer", false], 39: ["light sensor", true], 35: ["microphone", true], 36: ["current sensor", true],
                21: ["I2C SDA", false], 22: ["I2C SCL", false]
            },
            touchLabels: ["Logo", "P0", "P1", "P2", "P6", "P12"], lightEdge: null, soundEdge: null
        }
    };

    /** The profile every board starts with until a hardware package selects another one. */
    export const DEFAULT_PROFILE = "iotbit";
}
