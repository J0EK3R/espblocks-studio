// transport-state.ts - what the device cards, the project chip and the home strip show for each way to reach a board (task 233).
//
// Pure logic (no DOM, no storage access): the editor hands in the facts it knows (PIN stored, access code stored, broker settings
// stored) and gets one state per badge. The UI and the tests share these definitions (docs/devices.md, "Transport badges").
//
// Meaning of "configured": the NEXT upload over this transport needs no new setup or pairing. The editor cannot read the WiFi
// credentials stored on a board, so "WiFi configured" is derived from "the board was seen over the relay with the current settings".

import { BOARD_TRANSPORTS, boardSupports } from "../transport/board-transports";
import { Device, TransportId } from "./device-store";

/**
 * The badges, in display order. `mqtt` is the board's WiFi link (the id the device store uses for it), `broker` is the editor's
 * MQTT broker connection, which the WiFi path runs over (same state for all boards).
 */
export type BadgeId = "usb" | "ble" | "espnow" | "mqtt" | "broker";

/** Display order of the badges. */
export const BADGE_ORDER: BadgeId[] = ["usb", "ble", "espnow", "mqtt", "broker"];

/** Visible names of the badges. */
export const BADGE_LABELS: { [b in BadgeId]: string } = { usb: "USB", ble: "BLE", espnow: "Radio", mqtt: "WiFi", broker: "MQTT" };

/** Longer names for tooltips and screen readers. */
export const BADGE_LONG: { [b in BadgeId]: string } = {
    usb: "USB cable", ble: "Bluetooth", espnow: "Radio (ESP-NOW)", mqtt: "WiFi", broker: "MQTT broker"
};

/** unsupported = the board cannot do it (badge hidden), none = not set up, configured = ready, online = ready and reachable now. */
export type BadgeState = "unsupported" | "none" | "configured" | "online";

/** What the editor knows about its own setup (read from the stores by the caller). */
export interface StateEnv {
    /** A Bluetooth PIN is stored for this advertised device name. */
    hasBlePin(bleName: string): boolean;
    /** A radio access code (profile) is stored. */
    hasProfile: boolean;
    /** MQTT broker settings are stored. */
    hasBroker: boolean;
    /** The broker answered the last presence scan (at least one board is online over WiFi). */
    brokerLive: boolean;
}

/** Board id (BOARD_TRANSPORTS key) of a board title the editor reports, or null for an unknown board. */
const TITLE_TO_ID: { [title: string]: string } = { "iot:bit": "iotbit", "Matrix-bit": "matrixbit", "Web-bit V2": "webbitv2", "Fox:bit": "foxbit" };

/** Board id of a board title ("Fox:bit" -> "foxbit"), null when the title is empty or unknown. */
export function boardIdOfTitle(title: string | undefined): string | null {
    return (title && TITLE_TO_ID[title]) || null;
}

/** Board titles the mapping knows (the drift test compares them with the editor's board names). */
export const KNOWN_BOARD_TITLES = Object.keys(TITLE_TO_ID);

/** The state of one badge of one device. */
export function badgeState(d: Device, badge: BadgeId, env: StateEnv): BadgeState {
    const id = boardIdOfTitle(d.boardTitle);
    // the cable always works; a board of unknown type shows every badge (we cannot tell what it lacks)
    const supported = badge === "usb" || !id || boardSupports(id, badge === "broker" ? "mqtt" : badge);
    if (!supported) return "unsupported";
    if (badge === "broker") return !env.hasBroker ? "none" : env.brokerLive ? "online" : "configured";
    const info = d.transports[badge as TransportId];
    if (!info) return "none";
    // a transport the board was seen on counts only while the editor still holds what the next upload needs
    const ready = badge === "usb" ? true
        : badge === "ble" ? env.hasBlePin(String(info.data?.name || d.id.replace(/^ble:/, "")))
            : badge === "espnow" ? env.hasProfile : env.hasBroker;
    if (!ready) return "none";
    return info.online === true ? "online" : "configured";
}

/** The visible badges of a device (unsupported ones left out) with their states. */
export function deviceBadges(d: Device, env: StateEnv): { badge: BadgeId; state: BadgeState }[] {
    return BADGE_ORDER.map(badge => ({ badge, state: badgeState(d, badge, env) })).filter(b => b.state !== "unsupported");
}

/**
 * Summary over several devices (several targets selected): a badge is online when every device has it online, configured when
 * every device has it configured or online, otherwise none. Unsupported on every device = hidden.
 */
export function summarize(devices: Device[], env: StateEnv): { badge: BadgeId; state: BadgeState }[] {
    return BADGE_ORDER.map(badge => {
        const states = devices.map(d => badgeState(d, badge, env)).filter(s => s !== "unsupported");
        const state: BadgeState = states.length === 0 ? "unsupported" : states.every(s => s === "online") ? "online"
            : states.every(s => s === "online" || s === "configured") ? "configured" : "none";
        return { badge, state };
    }).filter(b => b.state !== "unsupported");
}

/** Number of transports a device can be reached over right now or without new setup (the narrow-screen chip shows this count). */
export function usableCount(d: Device, env: StateEnv): number {
    return deviceBadges(d, env).filter(b => b.badge !== "broker" && b.state !== "none").length;
}

/** Spoken / tooltip text of a badge ("WiFi: configured, reachable now"). */
export function badgeText(badge: BadgeId, state: BadgeState): string {
    const word = state === "online" ? "set up, reachable now" : state === "configured" ? "set up, not reachable now" : "not set up";
    return `${BADGE_LONG[badge]}: ${word}`;
}

/** Re-export for callers that only need the capability table (keeps one import for the UI). */
export { BOARD_TRANSPORTS };
