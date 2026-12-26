// music.ts - the "Music" category: tones on the passive buzzer.

/** Common note frequencies in Hz. */
enum Note {
    //% block="C"
    C = 262,
    //% block="D"
    D = 294,
    //% block="E"
    E = 330,
    //% block="F"
    F = 349,
    //% block="G"
    G = 392,
    //% block="A"
    A = 440,
    //% block="B"
    B = 494,
    //% block="High C"
    HighC = 523
}

/** Length of a note relative to a whole note. */
enum BeatFraction {
    //% block="1"
    Whole = 1,
    //% block="1/2"
    Half = 2,
    //% block="1/4"
    Quarter = 4,
    //% block="1/8"
    Eighth = 8
}

/** Built-in melodies. */
enum Melodies {
    //% block="dadadum"
    Dadadum = 0,
    //% block="ode"
    Ode = 1,
    //% block="power up"
    PowerUp = 2,
    //% block="power down"
    PowerDown = 3
}

/**
 * Music blocks for the on-board buzzer.
 */
//% color="#E30FC0" weight=90 icon="\uf025" block="Music"
namespace music {
    /**
     * Plays a tone for the given time and waits until it is finished.
     * @param frequency pitch in Hz, eg: 262
     * @param ms duration in milliseconds, eg: 250
     */
    //% blockId=music_play_tone block="play tone %frequency|for %ms|ms"
    //% ms.shadow=timePicker
    //% weight=100
    //% shim=music::playTone async
    export function playTone(frequency: number, ms: number): void { }

    /**
     * Starts a tone that keeps playing until stopped.
     * @param frequency pitch in Hz, eg: 262
     */
    //% blockId=music_ring_tone block="ring tone (Hz) %frequency"
    //% weight=90
    //% shim=music::ringTone
    export function ringTone(frequency: number): void { }

    /**
     * Waits without making sound.
     * @param ms rest time in milliseconds, eg: 250
     */
    //% blockId=music_rest block="rest (ms) %ms"
    //% ms.shadow=timePicker
    //% weight=80
    //% shim=music::rest async
    export function rest(ms: number): void { }

    /**
     * Stops any sound.
     */
    //% blockId=music_stop_all block="stop sound"
    //% weight=70
    //% shim=music::stopAllSounds
    export function stopAllSounds(): void { }

    /**
     * Plays a built-in melody and waits until it is finished.
     * @param melody the melody to play
     */
    //% blockId=music_play_melody block="play melody %melody"
    //% weight=60
    //% shim=music::playMelody async
    export function playMelody(melody: Melodies): void { }

    /**
     * Sets the tempo in beats per minute.
     * @param bpm tempo, eg: 120
     */
    //% blockId=music_set_tempo block="set tempo to (bpm) %bpm"
    //% weight=50
    //% shim=music::setTempo
    export function setTempo(bpm: number): void { }

    /**
     * Returns the tempo in beats per minute.
     */
    //% blockId=music_tempo block="tempo (bpm)"
    //% weight=49
    //% shim=music::tempo
    export function tempo(): number { return 120; }
}
