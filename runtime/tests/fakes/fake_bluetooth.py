# fake_bluetooth.py - fake of MicroPython's low-level `bluetooth` module for the runtime tests.
#
# BLE.instances records the radios; tests drive the board with fire(event, data) and read what it did
# from `notifications`, `advertising` and `active_calls`.


class UUID:
    """UUID wrapper (only the text is needed)."""

    def __init__(self, text):
        self.text = text


class BLE:
    instances = []

    def __init__(self):
        self.is_active = False
        self.handler = None
        self.config_values = {"mac": (0, bytes([0xAA, 0xBB, 0xCC, 0xDD, 0x1A, 0x2B]))}
        self.services = None
        self.buffers = {}
        self.read_buffer = {}
        self.notifications = []       # (conn, handle, bytes)
        self.advertising = []         # (interval_us, adv_data, resp_data)
        self.notify_failures = 0      # next N gatts_notify calls raise OSError
        self.unanswered_writes = 0    # writes whose handler reset the chip before the write response
        BLE.instances.append(self)

    def active(self, on=None):
        if on is None:
            return self.is_active
        self.is_active = on

    def config(self, *args, **kwargs):
        if args:
            return self.config_values[args[0]]
        self.config_values.update(kwargs)

    def irq(self, handler):
        self.handler = handler

    def gatts_register_services(self, services):
        self.services = services
        return [(10 + 2 * i, 11 + 2 * i) for i in range(len(services))]

    def gatts_set_buffer(self, handle, size, append=False):
        self.buffers[handle] = (size, append)

    def gatts_read(self, handle):
        data = self.read_buffer.get(handle, b"")
        self.read_buffer[handle] = b""
        return data

    def gatts_notify(self, conn, handle, data):
        if self.notify_failures:
            self.notify_failures -= 1
            raise OSError(12)
        self.notifications.append((conn, handle, bytes(data)))

    def gap_advertise(self, interval_us, adv_data=None, resp_data=None):
        self.advertising.append((interval_us, adv_data, resp_data))

    # ---- test helpers ----
    def fire(self, event, data):
        """Delivers an IRQ event to the registered handler."""
        self.handler(event, data)

    def write(self, handle, data):
        """Simulates the central writing `data` to a characteristic (append mode buffer).

        Like the real ESP32 stack the IRQ handler runs synchronously and the ATT write response is sent only after it returned.
        Returns True when the write was answered, False when the chip was reset inside the handler (the link died first: a
        browser then fails the write with "NetworkError", task 232). Unanswered writes are counted in `unanswered_writes`."""
        import fake_machine
        resets_before = len(fake_machine._resets)
        self.read_buffer[handle] = self.read_buffer.get(handle, b"") + bytes(data)
        self.fire(3, (1, handle))
        answered = len(fake_machine._resets) == resets_before
        if not answered:
            self.unanswered_writes += 1
        return answered
