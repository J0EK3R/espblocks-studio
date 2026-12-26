# Your own MQTT broker for WiFi upload (Mosquitto, wss, FritzBox)

For trying things out the public brokers in the WiFi dialog are enough. For daily use run your own broker: nobody else sees your
board names, and a broker user / password keeps strangers out. This guide builds Mosquitto on a Linux VM behind a FritzBox that
is reachable from the Internet with a MyFRITZ! name, so that the editor (on any page served over https) can reach it with
`wss://`. If you only use the editor inside your LAN with a page served over http (or from `localhost`), skip the certificate
part and use `ws://<vm>:9001`.

## 1. The picture

```
browser --wss://xyz.myfritz.net:8884--> FritzBox --port share--> VM Mosquitto :8884 (websockets + TLS)
board  --plain TCP, LAN--> VM Mosquitto :1883
```

The board is in your WiFi (same LAN as the VM), the browser comes from anywhere. Port 1883 is never opened to the Internet.

## 2. Prerequisites

* A Debian / Ubuntu VM with a fixed LAN address (give it a DHCP reservation in the FritzBox: *Home Network > Network > the
  device > Always assign this IPv4 address*).
* MyFRITZ! enabled (*Internet > MyFRITZ! Account*): you get a name like `xyz.myfritz.net`.
* `sudo apt install mosquitto mosquitto-clients certbot`.

## 3. FritzBox port shares

*Internet > Permit Access > Port Sharing > Add device for sharing* (choose the VM, *Port sharing*):

| Purpose | Protocol | Port on the Internet | Port to the VM |
|---|---|---|---|
| certificate issuing (can be closed afterwards, needed again for the renewal every 60 days) | TCP | 80 | 80 |
| browser (wss) | TCP | 8884 | 8884 |

Never share 1883.

## 4. DS-Lite / CGNAT (no public IPv4 address)

Many cable providers (and some DSL) give you DS-Lite: the FritzBox has no public IPv4 address, so IPv4 port shares cannot work
(*Internet > Online Monitor* shows an IPv4 address of the carrier network, MyFRITZ! says "no direct reachable"). Options:

1. **IPv6**: MyFRITZ! publishes an AAAA record. Allow the VM in *Internet > Permit Access > IPv6 permit* (TCP 80 and 8884, the
   VM's IPv6 address / interface ID). The browser's network must have IPv6 too.
2. **DNS-01 certificate with an own domain** (certbot with your DNS provider's plugin): no port 80 needed; the broker still has
   to be reachable on 8884 (IPv6) from where you use the editor.
3. **WireGuard** (FritzBox supports it) or any VPN into your LAN, with the broker reachable only inside: use `ws://<vm>:9001`
   from a page served by `localhost`, or a certificate for a LAN name.

## 5. Certificate (Let's Encrypt)

```
sudo certbot certonly --standalone -d xyz.myfritz.net
```

Mosquitto runs as user `mosquitto` and cannot read `/etc/letsencrypt`. Copy the files with a deploy hook:

```
sudo tee /etc/letsencrypt/renewal-hooks/deploy/mosquitto.sh <<'EOF'
#!/bin/sh
install -d -o mosquitto -g mosquitto /etc/mosquitto/certs
install -o mosquitto -g mosquitto -m 640 /etc/letsencrypt/live/xyz.myfritz.net/fullchain.pem /etc/mosquitto/certs/fullchain.pem
install -o mosquitto -g mosquitto -m 640 /etc/letsencrypt/live/xyz.myfritz.net/privkey.pem /etc/mosquitto/certs/privkey.pem
systemctl reload mosquitto
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/mosquitto.sh
sudo /etc/letsencrypt/renewal-hooks/deploy/mosquitto.sh
sudo certbot renew --dry-run
```

## 6. Mosquitto

Users and an ACL:

```
sudo mosquitto_passwd -c /etc/mosquitto/passwd espblocks
printf 'user espblocks\ntopic readwrite espblocks/#\n' | sudo tee /etc/mosquitto/acl
```

`/etc/mosquitto/conf.d/espblocks.conf`:

```
# boards: plain TCP in the LAN only (see the firewall)
listener 1883
protocol mqtt
allow_anonymous false

# browsers: websockets with TLS
listener 8884
protocol websockets
certfile /etc/mosquitto/certs/fullchain.pem
keyfile /etc/mosquitto/certs/privkey.pem
# Mosquitto 2.x: this is the MINIMUM version (1.6 and earlier: the only one); TLS 1.3 stays allowed
tls_version tlsv1.2

password_file /etc/mosquitto/passwd
acl_file /etc/mosquitto/acl
message_size_limit 4096
max_keepalive 120
persistence true
```

The upload messages are at most about 700 bytes; retained messages (the board presence) must stay allowed (default). `sudo systemctl restart mosquitto`.

## 7. Firewall

Deny everything incoming first, then open what is needed (`ufw` allows all outgoing and denies incoming by default only after this):

```
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow from 192.168.0.0/16 to any port 1883 proto tcp
sudo ufw allow 8884/tcp
sudo ufw allow 80/tcp
```

`fail2ban` with the `mosquitto` jail (or a log watcher) stops password guessing. Do not forward 1883 in the FritzBox.

## 8. Test

```
mosquitto_sub -h localhost -p 1883 -u espblocks -P '...' -t 'espblocks/#' -v
```

In the editor WiFi dialog: browser address `wss://xyz.myfritz.net:8884`, board host = the VM's LAN name or IP, port 1883, the broker
user and password, **Save**, then enable the board over USB. The board's presence appears in `mosquitto_sub` as
`espblocks/<channel>/<board id>/hello`.

## 9. What the broker sees, and troubleshooting

* Sees: topic names (channel, board ids), board names and types in the presence message, message sizes and times.
  Does not see: programs, runtime, console output, the access code (all inside the encrypted channel).
* The broker user / password of the boards is plain text on the board's TCP connection in your LAN and in `/mqtt.json`; give that account only `espblocks/#`.
* Certificate does not match: the editor must use the exact `xyz.myfritz.net` name from the certificate.
* *DNS rebind protection*: if the FritzBox does not resolve the MyFRITZ! name inside your LAN, add it under *Home Network >
  Network > Network Settings > DNS Rebind Protection*; or point the board at the VM's LAN IP (the board host may differ from the browser address).
* IPv6 firewall: check the *IPv6 permit* entry when only IPv4 works.
* Connections drop after a minute: the keep-alive limit (`max_keepalive`) of the broker is smaller than the clients' 30 s.
* A board that is gone for good still shows `online` for a while: remove the stale presence with
  `mosquitto_pub -h localhost -u espblocks -P '...' -r -n -t 'espblocks/<channel>/<board id>/hello'`.

## Alternative: Mosquitto on Home Assistant

The *Mosquitto broker* app of Home Assistant (Settings > Apps) is a ready broker for the boards (port 1883, create a user in
Settings > People). For the browser a websockets listener with a certificate is needed: add to the app's configuration

```
customize:
  active: true
  folder: mosquitto
```

and put a file `mosquitto/espblocks.conf` into the HA `/share` folder with a second `listener 8884` + `protocol websockets` + `certfile` /
`keyfile` of the certificate you have (for example from the *Let's Encrypt* app, which stores them in `/ssl`). Publish 8884 in the FritzBox as above.
If you only edit from inside your LAN, a plain `listener 9001` + `protocol websockets` is enough and the editor is then used from
`localhost` (a page served over https cannot open `ws://`).
