# test_aes.py - AES-256 (pure Python and the cryptolib path) against FIPS-197 / SP 800-38A and OpenSSL vectors.
import json
import support
import fake_cryptolib

VEC = json.load(open("test/vectors/secure-vectors.json"))
KEY = bytes.fromhex("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4")


def test_ecb_blocks_of_sp800_38a():
    support.fresh()
    from espbits import _aes
    rk = _aes.expand_key(KEY)
    assert _aes.encrypt_block(rk, bytes.fromhex("6bc1bee22e409f96e93d7e117393172a")).hex() == "f3eed1bdb5d2a03c064b5a7e3db181f8"
    assert _aes.encrypt_block(rk, bytes.fromhex("ae2d8a571e03ac9c9eb76fac45af8e51")).hex() == "591ccb10d410ed26dc5ba74a31362870"


def test_fips197_c3():
    support.fresh()
    from espbits import _aes
    key = bytes(range(32))
    rk = _aes.expand_key(key)
    assert _aes.encrypt_block(rk, bytes.fromhex("00112233445566778899aabbccddeeff")).hex() == "8ea2b7ca516745bfeafc49904b496089"


def test_ctr_sp800_38a_f55_with_our_counter_layout():
    # F.5.5 uses a counter block f0f1..feff; ours is nonce12 | counter, so test the first two blocks with the matching nonce
    support.fresh()
    from espbits import _aes
    nonce12 = bytes.fromhex("f0f1f2f3f4f5f6f7f8f9fafb")
    # counter block 0 would be nonce12 | 00000000; the SP vector starts at fcfdfeff, so compare against the raw ECB stream
    rk = _aes.expand_key(KEY)
    block0 = _aes.encrypt_block(rk, nonce12 + b"\x00" * 4)
    data = bytes.fromhex("6bc1bee22e409f96e93d7e117393172a")
    assert _aes.ctr_xor(KEY, nonce12, data, use_cryptolib=False) == bytes(a ^ b for a, b in zip(data, block0))


def test_ctr_matches_openssl_vector_and_is_symmetric():
    support.fresh()
    from espbits import _aes
    v = VEC["aes"][0]
    out = _aes.ctr_xor(bytes.fromhex(v["key"]), bytes.fromhex(v["nonce12"]), bytes.fromhex(v["plain"]), use_cryptolib=False)
    assert out.hex() == v["out"]
    msg = bytes(range(100))
    ct = _aes.ctr_xor(KEY, b"\x01" * 12, msg, use_cryptolib=False)
    assert ct != msg and _aes.ctr_xor(KEY, b"\x01" * 12, ct, use_cryptolib=False) == msg


def test_cryptolib_path_gives_the_same_stream():
    support.fresh()
    import sys
    sys.modules["cryptolib"] = fake_cryptolib
    try:
        from espbits import _aes
        assert _aes._cryptolib is fake_cryptolib
        msg = bytes(range(77))
        assert _aes.ctr_xor(KEY, b"\x02" * 12, msg) == _aes.ctr_xor(KEY, b"\x02" * 12, msg, use_cryptolib=False)
    finally:
        del sys.modules["cryptolib"]


def test_key_length_is_checked():
    support.fresh()
    from espbits import _aes
    assert support.raises(ValueError, _aes.expand_key, b"short")
