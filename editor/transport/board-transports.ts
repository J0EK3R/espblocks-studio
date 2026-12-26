// board-transports.ts - which wireless upload transports each board can run.
//
// Mirrors the TRANSPORTS tuples of runtime/espbits/boards/*.py (a test compares both). The ESP32-S2 of the
// Web-bit V2 has no Bluetooth radio but supports WiFi and therefore ESP-NOW and the MQTT relay.

/** Board id (see runtime/espbits/boards) -> transport ids the hardware supports. */
export const BOARD_TRANSPORTS: { [board: string]: string[] } = {
    iotbit: ["ble", "espnow", "mqtt"],
    matrixbit: ["ble", "espnow", "mqtt"],
    webbitv2: ["espnow", "mqtt"],
    foxbit: ["ble", "espnow", "mqtt"]
};

/** True when the board supports the transport. Unknown boards support nothing wireless. */
export function boardSupports(board: string, transport: string): boolean {
    return (BOARD_TRANSPORTS[board] || []).indexOf(transport) >= 0;
}

/** True when the board can upload over Bluetooth. */
export function boardHasBle(board: string): boolean {
    return boardSupports(board, "ble");
}
