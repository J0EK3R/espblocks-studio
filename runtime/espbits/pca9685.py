# pca9685.py - register level driver of the PCA9685 16 channel PWM chip (I2C, default 0x40).
#
# Formulas and register values follow the datasheet and the Arduino port in
# workspace/esp32-SuperBit (our own MIT code), which uses the same test vectors:
# prescale = round(25 MHz / (4096 * f)) - 1  (50 Hz -> 121), channel n at register 0x06 + 4n.

from espbits import _sched

MODE1 = 0x00
PRESCALE = 0xFE
LED0_ON_L = 0x06        # channel n: ON_L ON_H OFF_L OFF_H
ALL_LED_ON_L = 0xFA     # all 16 channels at once
MODE1_SLEEP = 0x10
MODE1_RUN = 0x00
MODE1_RESTART_AI_ALLCALL = 0xA1     # restart | auto increment | all call
OSC_HZ = 25000000
CHANNELS = 16

# (on, off) register pairs of a channel
FULL_OFF = (0, 0x1000)  # full-OFF bit wins over everything
FULL_ON = (0x1000, 0)


def prescale_for(freq_hz):
    """Prescaler value for a PWM frequency, 0 when out of range (valid: 3..255)."""
    if freq_hz <= 0:
        return 0
    rounded = (OSC_HZ + 2048 * freq_hz) // (4096 * freq_hz)    # integer round(x)
    if rounded < 4 or rounded > 256:
        return 0
    return rounded - 1


def duty(counts):
    """(on, off) pair for a duty of 0..4095 of 4096 counts (0 = full off)."""
    if counts <= 0:
        return FULL_OFF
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
        """Writes (on, off) pairs to consecutive channels starting at `first`."""
        if not values or first < 0 or first + len(values) > CHANNELS:
            raise ValueError("invalid PCA9685 channel range")
        data = [LED0_ON_L + 4 * first]
        for on, off in values:
            data += (on & 0xFF, on >> 8, off & 0xFF, off >> 8)
        self._write(self.address, data)

    def all_off(self):
        """Switches all 16 channels off with one write."""
        self._write(self.address, (ALL_LED_ON_L, 0, 0, 0, 0x10))
