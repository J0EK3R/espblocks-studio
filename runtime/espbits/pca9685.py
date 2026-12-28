# pca9685.py - register level driver of the PCA9685 16 channel PWM chip (I2C, default 0x40).
#
# Formulas and register values follow the datasheet and the Arduino port in
# workspace/esp32-SuperBit (our own MIT code), which uses the same test vectors:
# prescale = round(25 MHz / (4096 * f)) - 1  (50 Hz -> 121), channel n at register 0x06 + 4n.

from espbits import _sched

MODE1 = 0x00
PRESCALE = 0xFE
LED0_ON_L = 0x06        # channel n: ON_L ON_H OFF_L OFF_H
MODE1_SLEEP = 0x10
MODE1_RUN = 0x00
MODE1_RESTART_AI_ALLCALL = 0xA1     # restart | auto increment | all call
OSC_HZ = 25000000
CHANNELS = 16

# (on, off) register pair of a channel that is switched off.
# HARDWARE FINDING 2026-12-28: the chip at 0x40 of the user's Super:bit accepts PCA9685 writes but is a clone (every
# register reads back 0x81 / 0). On it the datasheet "full OFF" bit (bit 12 of OFF) DRIVES THE OUTPUT FULLY ON: a motor
# kept running at full speed after motor_stop(). Writing (0, 0) stops it reliably (the original Yahboom driver does the
# same). So the full-on / full-off flags (bit 12 of ON / OFF) are NEVER written; "off" = (0, 0), "max" = (0, 4095).
OFF = (0, 0)


def prescale_for(freq_hz):
    """Prescaler value for a PWM frequency, 0 when out of range (valid: 3..255)."""
    if freq_hz <= 0:
        return 0
    rounded = (OSC_HZ + 2048 * freq_hz) // (4096 * freq_hz)    # integer round(x)
    if rounded < 4 or rounded > 256:
        return 0
    return rounded - 1


def duty(counts):
    """(on, off) pair for a duty of 0..4095 of 4096 counts (0 = off, 4095 = the maximum; no bit 12 flags)."""
    if counts <= 0:
        return OFF
    return (0, 4095 if counts > 4095 else int(counts))


class PCA9685:
    """One PCA9685 on an I2C bus. All bus traffic holds the shared bus lock."""

    def __init__(self, i2c, address=0x40):
        self.i2c = i2c
        self.address = address
        self.freq = 0

    def _write(self, address, data):
        """Writes bytes to a device address under the bus lock."""
        _sched.bus_lock.acquire()
        try:
            self.i2c.writeto(address, bytes(data))
        finally:
            _sched.bus_lock.release()

    def begin(self, freq_hz=50, general_call_reset=True):
        """Resets the chip, sets the PWM frequency and switches all channels off."""
        prescale = prescale_for(freq_hz)
        if prescale == 0:
            raise ValueError("PCA9685 frequency %d Hz out of range (24..1526)" % freq_hz)
        if general_call_reset:
            self._write(0x00, (0x06,))      # SWRST is a general call: address 0, data 0x06
        self._write(self.address, (MODE1, MODE1_SLEEP))      # prescaler only writable asleep
        self._write(self.address, (PRESCALE, prescale))
        self._write(self.address, (MODE1, MODE1_RUN))
        _sched.pause(1)                                      # oscillator settles (>= 500 us)
        self._write(self.address, (MODE1, MODE1_RESTART_AI_ALLCALL))
        self.freq = freq_hz
        self.all_off()

    def write_channels(self, first, values):
        """Writes (on, off) pairs to consecutive channels starting at `first`.

        One 5 byte transaction (register, ON_L, ON_H, OFF_L, OFF_H) per channel like the original driver: multi
        channel auto increment writes are not used because the clone chip (see OFF above) is only proven with these.
        """
        if not values or first < 0 or first + len(values) > CHANNELS:
            raise ValueError("invalid PCA9685 channel range")
        for i, (on, off) in enumerate(values):
            self._write(self.address, (LED0_ON_L + 4 * (first + i), on & 0xFF, on >> 8, off & 0xFF, off >> 8))

    def all_off(self):
        """Switches all 16 channels off by writing (0, 0) to each; the ALL_LED registers and bit 12 are not used."""
        self.write_channels(0, [OFF] * CHANNELS)
