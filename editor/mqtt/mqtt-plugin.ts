// mqtt-plugin.ts - upload over an MQTT broker as a transport plugin (docs/mqtt-upload.md, docs/broker-setup.md).
//
// discover(): connect to the broker over wss, subscribe `<root>/<channel>/+/hello` and read the RETAINED presence
// messages for a moment; only presences whose tag verifies with this browser's access code and that are online are
// listed (others are counted). open(): MqttPipe -> SecureChannelLink -> LinkFileStore, like ESP-NOW.

import { LinkFileStore } from "../upload/linkstore";
import { BleError } from "../upload/protocol-link";
import { SecureChannelLink, SecureLinkOptions } from "../secure/channel";
import { beaconValid, unhex } from "../secure/crypto";
import { ProfileStore } from "../secure/profile";
import { BOARD_NAMES, parseBeacon } from "../espnow/espnow-plugin";
import { LinkConnection } from "../transport/link-connection";
import { Availability, Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "../transport/registry";
import { boardSupports } from "../transport/board-transports";
import { MqttSession, MqttPipe } from "./mqtt-pipe";
import { MqttSettings, MqttSettingsStore } from "./settings";
import { MqttOptions, MqttWs, WsLike, brokerUrlProblem } from "./mqtt-ws";
import { DeviceStore } from "../devices/device-store";
import { recordMqttPresence } from "../devices/presence";

/** Largest protocol frame per MQTT message (runtime/espbits/_wifiup.py MAX_FRAME). */
export const MQTT_MAX_FRAME = 600;

/** What the plugin needs. */
export interface MqttHost {
    profile: ProfileStore;
    settings: MqttSettingsStore;
    /** Page protocol ("https:" in production). */
    pageProtocol?: () => string;
    /** Replaces the WebSocket (tests). */
    makeSocket?: (url: string) => WsLike;
    /** Time to collect the retained presence messages. */
    discoverMs?: number;
    /** Overrides of the link timing (tests use short timeouts). */
    linkOptions?: Partial<SecureLinkOptions>;
    /** How long to wait for the board after FINISH (WiFi + broker take a while). */
    restartMs?: number;
    /** The device list: every scan and every successful connection is recorded there (task 224). */
    devices?: DeviceStore;
}

/** A Connection that also ends the broker session. */
class MqttConnection extends LinkConnection {
    constructor(label: string, link: SecureChannelLink, store: LinkFileStore, private session: MqttSession, restartMs: number) {
        super("mqtt", label, link, store, async l => { await l.sayHello(); }, restartMs);
    }

    async close(): Promise<void> {
        await super.close();
        this.session.close();
    }
}

/** A verified, online board of a presence scan with everything its authenticated presence body tells. */
export interface PresenceBoard {
    id: string;
    name: string;
    boardTitle: string;
    /** Runtime version the board reported (content hash). */
    fw: string;
}

/** Result of a presence scan. */
export interface PresenceResult {
    entries: TargetEntry[];
    foreign: number;
    offline: number;
    /** The same boards as `entries`, with the data the device list stores. */
    boards: PresenceBoard[];
}

/** Reads the retained presence messages of `<root>/<channel>/+/hello` and keeps the verified online boards. */
export async function scanPresence(settings: MqttSettings, master: Uint8Array, opts: MqttOptions, ms: number): Promise<PresenceResult> {
    const ws = new MqttWs(settings.url, opts);
    const seen = new Map<string, Uint8Array>();
    ws.onMessage = (topic, payload) => {
        const parts = topic.split("/");
        if (parts.length === 4 && parts[3] === "hello") seen.set(parts[2], payload);
    };
    await ws.connect();
    try {
        await ws.subscribe(`${settings.root}/${settings.channel}/+/hello`);
        await new Promise(r => setTimeout(r, ms));
    } finally { ws.close(); }
    const entries: TargetEntry[] = [];
    const boards: PresenceBoard[] = [];
    let foreign = 0, offline = 0;
    for (const [bid, payload] of seen) {
        let info: { online?: boolean; body?: string; tag?: string };
        try { info = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { foreign++; continue; }
        if (info.online === false) { offline++; continue; }
        const body = info.body && /^[0-9a-f]*$/.test(info.body) ? unhex(info.body) : null;
        const tag = info.tag && /^[0-9a-f]{32}$/.test(info.tag) ? unhex(info.tag) : null;
        const parsed = body && parseBeacon(body);
        if (!body || !tag || !parsed || !(await beaconValid(master, bid, body, tag))) { foreign++; continue; }
        entries.push({ id: bid, label: parsed.name, detail: `${BOARD_NAMES[parsed.board] || "?"}, online` });
        boards.push({ id: bid, name: parsed.name, boardTitle: BOARD_NAMES[parsed.board] || "", fw: parsed.fw });
    }
    entries.sort((a, b) => a.label.localeCompare(b.label));
    return { entries, foreign, offline, boards };
}

/** The MQTT plugin. */
export function mqttPlugin(host: MqttHost): TransportPlugin {
    const options = (id: string, s: MqttSettings): MqttOptions => ({ clientId: "espblocks-ed-" + id, user: s.user || undefined, password: s.password || undefined, makeSocket: host.makeSocket });
    return {
        id: "mqtt",
        label: "WiFi (MQTT broker)",
        availability(env: Env): Availability {
            if (!boardSupports(env.board, "mqtt")) return { state: "unavailable", reason: `The ${env.boardTitle} cannot upload over MQTT.` };
            if (!host.makeSocket && typeof WebSocket === "undefined") return { state: "unavailable", reason: "This browser has no WebSocket." };
            const profile = !!host.profile.get();
            const s = host.settings.get();
            const configured = profile && !!s;
            if (!profile) return { state: "needs-setup", reason: "No access code yet: use the WiFi button to create one.", configured };
            if (!s) return { state: "needs-setup", reason: "No broker set up: use the WiFi button to choose one and set up a board over USB.", configured };
            const problem = brokerUrlProblem(s.url, host.pageProtocol ? host.pageProtocol() : location.protocol);
            if (problem) return { state: "unavailable", reason: problem, configured };
            return { state: "ready", configured };
        },
        async discover(_env: Env, ui: TransportUi): Promise<{ entries: TargetEntry[]; note?: string }> {
            const master = await host.profile.master();
            const s = host.settings.get();
            if (!master || !s) throw new BleError("No access code or broker: open the WiFi dialog first.");
            ui.log(`connecting to the broker ${s.url} ...`);
            const r = await scanPresence(s, master, options(crypto.getRandomValues(new Uint8Array(3)).join(""), s), host.discoverMs ?? 2500);
            if (host.devices) recordMqttPresence(host.devices, r, s);
            const last = host.settings.last();
            r.entries.sort((a, b) => (a.id === last ? -1 : 0) - (b.id === last ? -1 : 0));
            const notes: string[] = [];
            if (r.foreign) notes.push(`${r.foreign} board(s) with another access code on this channel.`);
            if (r.offline) notes.push(`${r.offline} board(s) offline.`);
            return { entries: r.entries, note: notes.join(" ") || undefined };
        },
        async open(_env: Env, target: TargetEntry | null, ui: TransportUi): Promise<Connection> {
            if (!target) throw new BleError("No board chosen.");
            const master = await host.profile.master();
            const s = host.settings.get();
            if (!master || !s) throw new BleError("No access code or broker: open the WiFi dialog first.");
            const session = new MqttSession(s.url, options(crypto.getRandomValues(new Uint8Array(3)).join(""), s), `${s.root}/${s.channel}/${target.id}`);
            const link = new SecureChannelLink(new MqttPipe(session), master, target.id, `WiFi: ${target.label}`,
                { maxFrame: MQTT_MAX_FRAME, handshakeMs: 2500, handshakeTries: 3, timeoutMs: 10000, ackWaitMs: 10000, ...host.linkOptions });
            try {
                await link.connect();
            } catch (e) {
                session.close();
                throw e instanceof BleError && /did not answer/.test(e.message)
                    ? new BleError(`${target.label} did not answer: it is offline, has another access code or another channel.`, e.code) : e;
            }
            host.settings.setLast(target.id);
            host.devices?.observe({ transport: "mqtt", id: target.id, name: target.label, data: { channel: s.channel, root: s.root } });
            const store = new LinkFileStore(link);
            store.onProgress = m => ui.log(m);
            const conn = new MqttConnection(`WiFi: ${target.label}`, link, store, session, host.restartMs ?? 45000);
            conn.targetId = target.id;
            return conn;
        }
    };
}
