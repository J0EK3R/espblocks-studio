// shims.d.ts - ambient declarations of the value-returning shims of 'radio' (see libs/iot/shims.d.ts for why).

declare namespace radio {
    /**
     * Returns a property of the last received packet: signal strength (dBm, about -30 is very good),
     * serial number of the sender (when it sends it) or the time the sender put on it (milliseconds).
     * @param type which property
     */
    //% blockId=radio_received_packet block="radio received packet %type"
    //% weight=45 blockGap=8
    //% shim=radio::receivedPacket
    function receivedPacket(type: RadioPacketProperty): number;
}
