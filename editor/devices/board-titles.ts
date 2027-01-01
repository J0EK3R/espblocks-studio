// board-titles.ts - the names the device list shows for the board types the runtime knows (shared by the Bluetooth plugin,
// the USB probe and the Add device flow, task 239).

/** Board table name (as written by `use_board("...")` and reported in the Bluetooth HELLO) -> the name shown in the list. */
export const BOARD_TITLES: { [board: string]: string } = { iotbit: "iot:bit", matrixbit: "Matrix-bit", webbitv2: "Web-bit V2", foxbit: "Fox:bit" };

/** The shown name of a board table name; "" when the type is unknown (the card then shows the neutral picture). */
export function titleOfBoard(board: string | undefined | null): string {
    return (board && BOARD_TITLES[board]) || "";
}

/** The board table name of a shown name ("Fox:bit" -> "foxbit"); "" when unknown. */
export function boardOfTitle(title: string | undefined | null): string {
    return Object.keys(BOARD_TITLES).find(b => BOARD_TITLES[b] === title) || "";
}
