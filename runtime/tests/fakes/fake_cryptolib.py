# fake_cryptolib.py - stand-in for MicroPython's `cryptolib` (mbedtls AES) built on the pure Python AES of
# espbits._aes, so that the cryptolib code path of _aes.ctr_xor can be tested without a board.
from espbits import _aes


class aes:
    """cryptolib.aes(key, mode): only ECB (mode 1) encryption is needed by the runtime."""

    def __init__(self, key, mode):
        assert mode == 1, "only ECB is used"
        self._rk = _aes.expand_key(key)

    def encrypt(self, block):
        """Encrypts one 16 byte block."""
        return _aes.encrypt_block(self._rk, block)
