// settings.ts - the MQTT upload settings of this browser (broker, topic root, channel). The WiFi password is NOT
// stored: it is typed when a board is set up over USB and only lives on that board (docs/mqtt-upload.md).

import { StorageLike } from "../ble/pin-store";
import { hex } from "../secure/crypto";

/** Where the editor (wss) and the board (plain TCP) reach the broker. */
export interface MqttSettings {
    /** Browser address, e.g. wss://broker.hivemq.com:8884/mqtt. */
    url: string;
    /** Broker address as the BOARD sees it (may differ: LAN name or IP of the same broker). */
    boardHost: string;
    boardPort: number;
    user: string;
    password: string;
    /** First topic level, default "espblocks". */
    root: string;
    /** Random namespace (8 hex digits); not a secret, keeps boards of strangers on a public broker apart. */
    channel: string;
}

/** Broker presets of the setup dialog. */
export const BROKER_PRESETS: { label: string; url: string; boardHost: string; boardPort: number }[] = [
    { label: "HiveMQ public broker (test only)", url: "wss://broker.hivemq.com:8884/mqtt", boardHost: "broker.hivemq.com", boardPort: 1883 },
    { label: "Mosquitto test broker (test only)", url: "wss://test.mosquitto.org:8081", boardHost: "test.mosquitto.org", boardPort: 1883 }
];

const KEY = "espblocks.mqtt";
const LAST_KEY = "espblocks.mqtt.last";

/** A random channel name. */
export function randomChannel(): string {
    return hex(crypto.getRandomValues(new Uint8Array(4)));
}

/** True for a usable topic part (no separators or wildcards). */
export function validTopicPart(s: string): boolean {
    return /^[A-Za-z0-9._-]{1,32}$/.test(s);
}

/** Settings and the last used board, in localStorage that never throws. */
export class MqttSettingsStore {
    constructor(private storage: StorageLike | null) { }

    /** Saved settings or null. */
    get(): MqttSettings | null {
        try {
            const raw = this.storage?.getItem(KEY);
            const s = raw ? JSON.parse(raw) : null;
            if (!s || typeof s.url !== "string" || !s.url || !s.boardHost || !validTopicPart(s.root) || !validTopicPart(s.channel)) return null;
            return { url: s.url, boardHost: s.boardHost, boardPort: Number(s.boardPort) || 1883, user: s.user || "", password: s.password || "", root: s.root, channel: s.channel };
        } catch (e) { return null; }
    }

    /** Saves after checking the topic parts. */
    set(s: MqttSettings): MqttSettings {
        if (!validTopicPart(s.root) || !validTopicPart(s.channel)) throw new Error("Topic root and channel may only contain letters, digits, dot, dash and underscore.");
        if (!s.url || !s.boardHost) throw new Error("Enter the broker address for the browser and for the board.");
        try { this.storage?.setItem(KEY, JSON.stringify(s)); } catch (e) { /* not remembered */ }
        return s;
    }

    /** The board used last (its id), or "". */
    last(): string {
        try { return this.storage?.getItem(LAST_KEY) || ""; } catch (e) { return ""; }
    }

    setLast(id: string): void {
        try { this.storage?.setItem(LAST_KEY, id); } catch (e) { /* not remembered */ }
    }
}
