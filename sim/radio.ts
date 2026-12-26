// radio.ts - simulator implementation of the Radio blocks (the shims declared in libs/radio).
//
// It mirrors runtime/espbits/radio.py: the same settings, the same group filter, the same hardware trace entries.
// Packets travel between simulator instances of the same origin (two editor windows, two tabs, several simulator iframes)
// over a BroadcastChannel; a panel in the simulator view injects packets, so a single board can be tested alone (the
// panel acts as the second board). Like on a real board a board never receives its own packets.

/// <reference path="./board.ts" />

namespace espsim {
    /** A radio packet as it travels between simulator instances. */
    export interface RadioPacket {
        from: string;
        type: number;          // 1 number, 2 string, 3 value
        group: number;
        serial: number;
        time: number;
        name?: string;
        value?: number;
        text?: string;
    }

    export const RADIO_NUMBER = 1, RADIO_STRING = 2, RADIO_VALUE = 3;
    export const RADIO_RSSI = -60;           // the simulated signal strength of every received packet
    const CHANNEL_NAME = "espblocks-radio";

    /** Random id of this simulator instance (its serial number and the sender id of its packets). */
    const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const serial = Math.floor(Math.random() * 0xFFFFFFFF);
    let channel: BroadcastChannel | null = null;

    /** The shared ether of this origin (created on first use; listening starts then). */
    export function ether(): BroadcastChannel | null {
        if (channel || typeof BroadcastChannel === "undefined") return channel;
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = ev => deliver(ev.data as RadioPacket);
        return channel;
    }

    /** Receives a packet: group filter, properties of the last packet, handler event. */
    export function deliver(p: RadioPacket): void {
        const b = pxsim.board();
        if (!b || p.from === instanceId || p.group !== b.state.radio.group) return;
        b.state.radio.last = [RADIO_RSSI, p.serial, p.time];
        let args: any[];
        if (p.type === RADIO_NUMBER) args = [p.value];
        else if (p.type === RADIO_STRING) args = [p.text];
        else args = [p.name, p.value];
        b.state.radio.received = p.type === RADIO_VALUE ? `${p.name} = ${p.value}` : String(args[0]);
        b.radioBus.queue(ID_RADIO, p.type, args as any);   // the bus passes the list on as the handler arguments
        pxsim.runtime.queueDisplayUpdate();
    }

    /** Sends a packet to the other instances. */
    export function sendRadio(p: Partial<RadioPacket> & { type: number }): void {
        const r = pxsim.board().state.radio;
        r.used = true;
        const packet: RadioPacket = { from: instanceId, group: r.group, serial: r.sendSerial ? serial : 0, time: Math.floor(pxsim.runtime.runningTime()) & 0x7FFFFFFF, ...p };
        r.sent = p.type === RADIO_VALUE ? `${p.name} = ${p.value}` : String(p.type === RADIO_NUMBER ? p.value : p.text);
        const e = ether();
        if (e) e.postMessage(packet);
        pxsim.runtime.queueDisplayUpdate();
    }

    /** Text cut to `max` UTF-8 bytes, like the board does. */
    export function cutRadioText(text: string, max: number): string {
        const bytes = new TextEncoder().encode(text);
        return bytes.length <= max ? text : new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, max)).replace(/\uFFFD+$/, "");
    }

    /** Updates the radio panel of the simulator view. */
    export function updateRadioPanel(root: HTMLElement, s: State): void {
        const panel = root.querySelector("#esp-radio") as HTMLElement;
        if (!panel) return;
        panel.style.display = s.radio.used ? "" : "none";
        (root.querySelector("#esp-radio-info") as HTMLElement).textContent = `group ${s.radio.group}, channel ${s.radio.channel}, power ${s.radio.power} (simulated)`;
        (root.querySelector("#esp-radio-log") as HTMLElement).textContent = `sent: ${s.radio.sent || "-"} | received: ${s.radio.received || "-"}`;
    }

    /** Hooks the inject button: the panel plays a second board in the program's group. */
    export function wireRadioPanel(root: HTMLElement, board: pxsim.Board): void {
        const button = root.querySelector("#esp-radio-inject");
        if (!button) return;
        button.addEventListener("click", () => {
            const kind = (root.querySelector("#esp-radio-kind") as HTMLSelectElement).value;
            const name = (root.querySelector("#esp-radio-name") as HTMLInputElement).value;
            const val = (root.querySelector("#esp-radio-val") as HTMLInputElement).value;
            const p: RadioPacket = { from: "panel", type: kind === "number" ? RADIO_NUMBER : kind === "string" ? RADIO_STRING : RADIO_VALUE, group: board.state.radio.group, serial: 4242, time: 0 };
            if (kind === "string") p.text = val; else p.value = parseFloat(val) || 0;
            if (kind === "value") p.name = name;
            deliver(p);
        });
    }
}

namespace pxsim {
    export namespace radio {
        function state() { return board().state.radio; }
        /** Marks the radio as used (the panel appears, the station interface counts as on for the ADC2 rule) and starts listening to the other simulator instances. */
        function used(): void { state().used = true; board().state.wifiStarted = true; espsim.ether(); }
        function clamp(v: number, lo: number, hi: number): number { return v < lo ? lo : v > hi ? hi : v; }

        export function setGroup(id: number): void {
            state().group = clamp(Math.trunc(id), 0, 255);
            used();
            board().record("radio.set_group", state().group);
        }
        export function setChannel(channel: number): void {
            state().channel = clamp(Math.trunc(channel), 1, 13);
            used();
            board().record("radio.set_channel", state().channel);
        }
        export function setTransmitPower(power: number): void {
            state().power = clamp(Math.trunc(power), 0, 7);
            used();
            board().record("radio.set_transmit_power", state().power);
        }
        export function setTransmitSerialNumber(transmit: boolean): void {
            state().sendSerial = !!transmit;
            used();
            board().record("radio.set_transmit_serial_number", transmit ? 1 : 0);
        }
        export function sendNumber(value: number): void {
            board().record("radio.send_number", value);
            espsim.sendRadio({ type: espsim.RADIO_NUMBER, value });
        }
        export function sendString(text: string): void {
            board().record("radio.send_string", text);
            espsim.sendRadio({ type: espsim.RADIO_STRING, text: espsim.cutRadioText(text, 200) });
        }
        export function sendValue(name: string, value: number): void {
            board().record("radio.send_value", name, value);
            espsim.sendRadio({ type: espsim.RADIO_VALUE, name: espsim.cutRadioText(name, 16), value });
        }
        export function onReceivedNumber(handler: RefAction): void { used(); board().radioBus.listen(espsim.ID_RADIO, espsim.RADIO_NUMBER, handler); }
        export function onReceivedString(handler: RefAction): void { used(); board().radioBus.listen(espsim.ID_RADIO, espsim.RADIO_STRING, handler); }
        export function onReceivedValue(handler: RefAction): void { used(); board().radioBus.listen(espsim.ID_RADIO, espsim.RADIO_VALUE, handler); }
        export function receivedPacket(type: number): number {
            return type >= 0 && type < 3 ? state().last[type] : 0;
        }
    }
}
