# fake_network.py - fake of MicroPython's `network` module (station mode only).
#
# WLAN.instances records the station objects; tests set `link_up` / `rssi_dbm` and read
# `connect_calls` to see what the runtime asked for.

STA_IF = 0


class WLAN:
    instances = []

    def __new__(cls, interface):
        # like MicroPython: one object per interface
        for old in cls.instances:
            if old.interface == interface:
                return old
        return super().__new__(cls)

    def __init__(self, interface):
        if any(w is self for w in WLAN.instances):
            return
        self.interface = interface
        self.is_active = False
        self.link_up = False
        self.connect_calls = []
        self.ip = "192.168.0.50"
        self.rssi_dbm = -61
        self.connect_makes_link = True      # connect() brings the link up immediately
        WLAN.instances.append(self)

    def active(self, on=None):
        if on is None:
            return self.is_active
        self.is_active = on

    def connect(self, ssid, password):
        self.connect_calls.append((ssid, password))
        if self.connect_makes_link:
            self.link_up = True

    def disconnect(self):
        self.link_up = False

    def isconnected(self):
        return self.link_up

    def ifconfig(self):
        return (self.ip, "255.255.255.0", "192.168.0.1", "192.168.0.1")

    def status(self, what):
        if what == "rssi":
            return self.rssi_dbm
        raise ValueError(what)
