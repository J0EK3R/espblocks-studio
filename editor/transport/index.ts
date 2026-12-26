// index.ts - registers the built-in transports. To add a transport: write a plugin (editor/transport/registry.ts) and
// register it here (docs/how-to-add-a-transport.md).

import { espnowPlugin, EspNowHost } from "../espnow/espnow-plugin";
import { BlePluginHost, blePlugin } from "./ble-plugin";
import { registerTransport } from "./registry";
import { UsbHost, usbPlugin } from "./usb-plugin";

/** Everything the built-in plugins need from the editor. */
export interface TransportHosts {
    usb: UsbHost;
    ble: BlePluginHost;
    espnow: EspNowHost;
}

/** Registers USB, Bluetooth and ESP-NOW (in the order the chooser lists them). */
export function registerBuiltinTransports(hosts: TransportHosts): void {
    registerTransport(usbPlugin(hosts.usb));
    registerTransport(blePlugin(hosts.ble));
    registerTransport(espnowPlugin(hosts.espnow));
}
