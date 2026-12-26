# _aes.py - AES-256 in CTR mode for the secure channel (docs/secure-channel.md).
#
# MicroPython builds ship `cryptolib` (mbedtls) with an ECB mode; it is used when present, otherwise the
# pure Python fallback below runs (about 1 KB/s on an ESP32 - fine for the handshake, slow for a runtime
# upload, which is why the docs ask for a build with cryptolib). Only the ENCRYPT direction is needed:
# CTR mode builds its key stream from block encryptions and decrypts with the same function.
#
# Counter block layout (identical to WebCrypto AES-CTR with length 32): nonce12 | counter u32 big endian.

try:
    import cryptolib as _cryptolib
except ImportError:
    _cryptolib = None

_SBOX = None          # built on first use (256 bytes), see _tables()
_XT = None            # multiply-by-2 table in GF(2^8)


def _tables():
    """Builds the S-box and the xtime table once (kept out of import time and out of RAM when cryptolib exists)."""
    global _SBOX, _XT
    if _SBOX is not None:
        return
    sbox = bytearray(256)
    p = q = 1
    while True:
        # p = p * 3, q = q / 3 in GF(2^8); together they walk through all non-zero elements
        p = p ^ ((p << 1) & 0xFF) ^ (0x1B if p & 0x80 else 0)
        q ^= q << 1
        q ^= q << 2
        q ^= q << 4
        q &= 0xFF
        if q & 0x80:
            q ^= 0x09
        x = q ^ ((q << 1) | (q >> 7)) & 0xFF ^ ((q << 2) | (q >> 6)) & 0xFF ^ ((q << 3) | (q >> 5)) & 0xFF ^ ((q << 4) | (q >> 4)) & 0xFF
        sbox[p] = (x ^ 0x63) & 0xFF
        if p == 1:
            break
    sbox[0] = 0x63
    _SBOX = bytes(sbox)
    _XT = bytes(((i << 1) ^ (0x1B if i & 0x80 else 0)) & 0xFF for i in range(256))


def expand_key(key):
    """AES-256 key schedule: 32 byte key -> 15 round keys of 16 bytes (as one 240 byte bytearray)."""
    _tables()
    if len(key) != 32:
        raise ValueError("AES-256 needs a 32 byte key")
    w = bytearray(key)
    rcon = 1
    for i in range(8, 60):
        t = bytearray(w[(i - 1) * 4:i * 4])
        if i % 8 == 0:
            t = bytearray((_SBOX[t[1]] ^ rcon, _SBOX[t[2]], _SBOX[t[3]], _SBOX[t[0]]))
            rcon = _XT[rcon]
        elif i % 8 == 4:
            t = bytearray(_SBOX[b] for b in t)
        base = (i - 8) * 4
        w += bytes(w[base + j] ^ t[j] for j in range(4))
    return w


def encrypt_block(round_keys, block):
    """Encrypts one 16 byte block with the expanded key (pure Python)."""
    s = bytearray(a ^ b for a, b in zip(block, round_keys[0:16]))
    for rnd in range(1, 15):
        s = bytearray(_SBOX[b] for b in s)
        # ShiftRows (state is column major: index = 4 * column + row)
        s = bytearray((s[0], s[5], s[10], s[15], s[4], s[9], s[14], s[3], s[8], s[13], s[2], s[7], s[12], s[1], s[6], s[11]))
        if rnd != 14:
            s = _mix_columns(s)
        k = round_keys[rnd * 16:rnd * 16 + 16]
        s = bytearray(a ^ b for a, b in zip(s, k))
    return bytes(s)


def _mix_columns(s):
    """MixColumns for all four columns."""
    out = bytearray(16)
    for c in range(0, 16, 4):
        a0, a1, a2, a3 = s[c], s[c + 1], s[c + 2], s[c + 3]
        x0, x1, x2, x3 = _XT[a0], _XT[a1], _XT[a2], _XT[a3]
        out[c] = x0 ^ x1 ^ a1 ^ a2 ^ a3
        out[c + 1] = a0 ^ x1 ^ x2 ^ a2 ^ a3
        out[c + 2] = a0 ^ a1 ^ x2 ^ x3 ^ a3
        out[c + 3] = x0 ^ a0 ^ a1 ^ a2 ^ x3
    return out


def ecb_encryptor(key, use_cryptolib=True):
    """Returns f(block16) -> block16 using cryptolib when available (and allowed), else pure Python."""
    if use_cryptolib and _cryptolib is not None:
        aes = _cryptolib.aes(key, 1)       # mode 1 = ECB
        return aes.encrypt
    rk = expand_key(key)
    return lambda block: encrypt_block(rk, block)


def ctr_xor(key, nonce12, data, use_cryptolib=True):
    """AES-256-CTR: XORs data with the key stream of counter blocks nonce12 | u32 BE counter (from 0). Encrypts and decrypts."""
    enc = ecb_encryptor(key, use_cryptolib)
    out = bytearray(len(data))
    for i in range(0, len(data), 16):
        stream = enc(nonce12 + (i // 16).to_bytes(4, "big"))
        chunk = data[i:i + 16]
        for j in range(len(chunk)):
            out[i + j] = chunk[j] ^ stream[j]
    return bytes(out)
