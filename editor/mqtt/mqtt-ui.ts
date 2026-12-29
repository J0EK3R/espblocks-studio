// mqtt-ui.ts - the "WiFi" dialog: broker, WiFi network and "Enable WiFi upload on this board" (written over USB).
// The access code is the one of the Radio dialog (the same profile pairs every wireless transport). Plain DOM; element ids
// are used by the Playwright tests.

import { BOX_CSS, BTN_CSS, el, explainBleError, modal } from "../ble/ble-ui";
import { ProfileStore } from "../secure/profile";
import { BROKER_PRESETS, MqttSettings, MqttSettingsStore, randomChannel } from "./settings";
import { brokerUrlProblem } from "./mqtt-ws";

/** What the dialog may ask of the editor. */
export interface WifiHost {
    profile: ProfileStore;
    settings: MqttSettingsStore;
    /** Why the selected board cannot use MQTT upload, or "". */
    boardProblem(): string;
    /** Warning shown before enabling WiFi on a board that can also run Bluetooth upload (memory), or "". */
    memoryWarning(): string;
    /** USB: installs the runtime and writes /mqtt.json (WiFi, broker, key from the profile); restarts the board. */
    enableOnBoard(name: string, ssid: string, password: string, s: MqttSettings): Promise<void>;
    /** USB: removes /mqtt.json (the WiFi password leaves the board). */
    disableOnBoard(): Promise<void>;
    connectionPref(): string | null;
    setConnectionPref(id: string | null): void;
}

let open = false;

/** Opens the dialog. */
export function openWifiDialog(host: WifiHost): void {
    if (open) return;
    open = true;
    const saved = host.settings.get();
    const status = el("p", "font-weight:bold", { id: "esp-wifi-status" });
    const error = el("p", "color:#a40000;white-space:pre-wrap", { id: "esp-wifi-error" });
    const preset = el("select", "", { id: "esp-wifi-preset" }, el("option", "", { value: "", textContent: "custom broker" }),
        ...BROKER_PRESETS.map((p, i) => el("option", "", { value: String(i), textContent: p.label })));
    const url = el("input", "width:100%", { id: "esp-wifi-url", type: "text", placeholder: "wss://broker.example.net:8884/mqtt", value: saved?.url || BROKER_PRESETS[0].url });
    const bhost = el("input", "width:60%", { id: "esp-wifi-bhost", type: "text", placeholder: "broker as the board sees it (name or IP)", value: saved?.boardHost || BROKER_PRESETS[0].boardHost });
    const bport = el("input", "width:5em", { id: "esp-wifi-bport", type: "text", value: String(saved?.boardPort || 1883) });
    const user = el("input", "width:9em", { id: "esp-wifi-user", type: "text", placeholder: "broker user", value: saved?.user || "" });
    const pass = el("input", "width:9em", { id: "esp-wifi-pass", type: "password", placeholder: "broker password", value: saved?.password || "" });
    const root = el("input", "width:8em", { id: "esp-wifi-root", type: "text", value: saved?.root || "espblocks" });
    const channel = el("input", "width:8em", { id: "esp-wifi-channel", type: "text", value: saved?.channel || randomChannel() });
    const ssid = el("input", "width:11em", { id: "esp-wifi-ssid", type: "text", placeholder: "WiFi name (SSID)" });
    const wpass = el("input", "width:11em", { id: "esp-wifi-wpass", type: "password", placeholder: "WiFi password" });
    const name = el("input", "width:9em", { id: "esp-wifi-name", type: "text", placeholder: "board name", value: "Board 1" });
    const save = el("button", BTN_CSS, { id: "esp-wifi-save", textContent: "Save broker settings" });
    const enable = el("button", BTN_CSS, { id: "esp-wifi-enable", textContent: "Enable WiFi upload on this board (USB)" });
    const disable = el("button", BTN_CSS + ";background:#a05a00", { id: "esp-wifi-disable", textContent: "Disable (USB)" });
    const use = el("button", BTN_CSS, { id: "esp-wifi-use", textContent: "Download over WiFi" });
    const close = el("button", BTN_CSS + ";background:#777", { id: "esp-wifi-close", textContent: "Close" });
    const problem = host.boardProblem();
    if (problem) enable.disabled = true;
    preset.addEventListener("change", () => {
        const p = BROKER_PRESETS[Number((preset as HTMLSelectElement).value)];
        if (p) { url.value = p.url; bhost.value = p.boardHost; bport.value = String(p.boardPort); }
    });
    /** Reads and checks the form. */
    const read = (): MqttSettings => {
        const bad = brokerUrlProblem(url.value.trim(), location.protocol);
        if (bad) throw new Error(bad);
        return host.settings.set({ url: url.value.trim(), boardHost: bhost.value.trim(), boardPort: parseInt(bport.value, 10) || 1883,
            user: user.value, password: pass.value, root: root.value.trim(), channel: channel.value.trim() });
    };
    const busy = async (fn: () => Promise<void>, doing: string, done: string) => {
        error.textContent = "";
        status.textContent = doing;
        [enable, disable, save].forEach(b => b.disabled = true);
        try { await fn(); status.textContent = done; } catch (e) { error.textContent = explainBleError(e); status.textContent = ""; }
        finally { [disable, save].forEach(b => b.disabled = false); enable.disabled = !!problem; }
    };
    save.addEventListener("click", () => { try { error.textContent = ""; read(); status.textContent = "Saved."; } catch (e) { error.textContent = (e as Error).message; } });
    enable.addEventListener("click", () => void busy(async () => {
        const s = read();
        if (!ssid.value.trim()) throw new Error("Enter the WiFi name the board should join.");
        if (!host.profile.get()) host.profile.generate();
        await host.enableOnBoard(name.value.trim() || "Board", ssid.value.trim(), wpass.value, s);
        host.setConnectionPref("mqtt");
    }, "Installing the runtime and enabling WiFi upload over USB ...", "Enabled. The board restarts and joins the WiFi network; then use Download."));
    disable.addEventListener("click", () => void busy(() => host.disableOnBoard(), "Disabling over USB ...", "WiFi upload is off on this board (the WiFi password is gone)."));
    use.addEventListener("click", () => { host.setConnectionPref("mqtt"); status.textContent = "Download uses WiFi."; });
    const info = el("p", "", {}, "Upload over WiFi through an MQTT broker, from anywhere the broker is reachable. The program travels end to end " +
        "encrypted with your access code (create it in the Radio dialog); the broker only sees ciphertext. Own broker: docs/broker-setup.md. " +
        "Public test brokers are fine to try but anybody can see that your boards exist.");
    const box = el("div", BOX_CSS + ";max-height:90vh;overflow:auto", {}, el("h3", "margin:0 0 8px", { textContent: "WiFi upload (MQTT broker)" }), info,
        el("b", "", { textContent: "Broker" }),
        el("div", "margin:4px 0", {}, preset), el("div", "margin:4px 0", {}, el("span", "", { textContent: "Browser (wss): " }), url),
        el("div", "margin:4px 0", {}, el("span", "", { textContent: "Board (plain): " }), bhost, bport),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, user, pass, root, channel, save),
        el("b", "", { textContent: "This board (USB)" }), el("p", "color:#7a4a00", { id: "esp-wifi-problem", textContent: problem }),
        el("p", "color:#7a4a00", { id: "esp-wifi-memory", textContent: host.memoryWarning() }),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, ssid, wpass, name),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, enable, disable),
        status, error, el("div", "display:flex;gap:6px", {}, use, close));
    const remove = modal("esp-wifi", box);
    close.addEventListener("click", () => { remove(); open = false; });
}
