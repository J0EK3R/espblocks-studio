// board-ble.ts - which boards can upload over Bluetooth.
//
// Mirrors the HAS_BLE constants of runtime/espbits/boards/*.py (a test compares both). Boards with an
// ESP32-S2 (Web-bit V2) have no Bluetooth radio at all.

/** Board id (see runtime/espbits/boards) -> Bluetooth upload possible. */
export const BOARD_HAS_BLE: { [board: string]: boolean } = {
    iotbit: true,
    matrixbit: true,
    webbitv2: false
};

/** True when the board can upload over Bluetooth. Unknown boards are treated as "no". */
export function boardHasBle(board: string): boolean {
    return !!BOARD_HAS_BLE[board];
}
