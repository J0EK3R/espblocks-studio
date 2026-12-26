// shims.d.ts - ambient declarations of the value-returning shims of 'iot'.
//
// PXT compiles a shim whose body is not empty as plain TypeScript (the body is the 'dummy'),
// so the simulator would never call pxsim.<namespace>.<function>. Declaring the function here
// (no body) makes the compiler call the simulator implementation in sim/*.ts.


declare namespace wifi {
    /**
     * Connects to a WiFi network and waits up to 15 seconds. The board reconnects by itself later.
     * Returns true when connected.
     * @param ssid name of the network
     * @param password password of the network
     */
    //% blockId=wifi_connect block="connect to WiFi %ssid|password %password"
    //% weight=100 blockGap=8
    //% shim=wifi::connect
    function connect(ssid: string, password: string): boolean;

    /**
     * Returns true when the board is connected to the network.
     */
    //% blockId=wifi_is_connected block="WiFi connected"
    //% weight=95 blockGap=8
    //% shim=wifi::isConnected
    function isConnected(): boolean;

    /**
     * Returns the IP address of the board ("" when not connected).
     */
    //% blockId=wifi_ip_address block="WiFi IP address"
    //% weight=90 blockGap=8
    //% shim=wifi::ipAddress
    function ipAddress(): string;

    /**
     * Returns the signal strength in dBm (about -30 is very good, -90 is very weak).
     */
    //% blockId=wifi_rssi block="WiFi signal strength"
    //% weight=85 blockGap=8
    //% shim=wifi::rssi
    function rssi(): number;

    /**
     * Downloads a web page (HTTP, not HTTPS) and returns the text, or "" on failure.
     * @param url address, eg: "http://example.com/"
     */
    //% blockId=wifi_http_get block="HTTP get %url"
    //% weight=80 blockGap=8
    //% shim=wifi::httpGet
    function httpGet(url: string): string;
}

declare namespace mqtt {
    /**
     * Connects to an MQTT broker (needs WiFi). Returns true when connected; the board
     * reconnects by itself and subscribes again.
     * @param host address of the broker, eg: "192.168.0.10"
     * @param port usually 1883, eg: 1883
     * @param clientId a name that is unique on the broker, eg: "espblocks1"
     */
    //% blockId=mqtt_connect block="MQTT connect to %host|port %port|client id %clientId"
    //% weight=100 blockGap=8
    //% shim=mqtt::connect
    function connect(host: string, port: number, clientId: string): boolean;

    /**
     * Returns true when the MQTT connection is open.
     */
    //% blockId=mqtt_is_connected block="MQTT connected"
    //% weight=90 blockGap=8
    //% shim=mqtt::isConnected
    function isConnected(): boolean;
}
