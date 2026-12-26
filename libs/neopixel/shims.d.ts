// shims.d.ts - ambient declaration of the one value-returning shim of 'neopixel'.
//
// A shim with a non-empty body is compiled as plain TypeScript, so the simulator would never call
// pxsim.neopixel.stripCreate. Declaring it here (no body) makes the compiler call sim/ext.ts.

declare namespace neopixel {
    /** Creates the strip state in the simulator / on the board and returns its id. */
    //% shim=neopixel::stripCreate
    function stripCreate(pin: number, numleds: number, mode: number): number;
}
