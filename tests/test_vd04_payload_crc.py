"""Cross-runtime regression for packet payload protection and legacy VD04."""
import hashlib
import json
import pathlib
import struct
import subprocess
import sys
import tempfile
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import HEADER_SIZE, TILE_HEADER_SIZE, unpack_header, unpack_tile
from vd04 import build_packets

PAYLOAD_CRC = 8


def legacy(packet, tile):
    """Build a genuine version-1 header-only-CRC packet from a new one."""
    out = bytearray(packet)
    flag_offset, header_size = (14, TILE_HEADER_SIZE) if tile else (16, HEADER_SIZE)
    out[flag_offset] &= ~PAYLOAD_CRC
    out[header_size - 4:header_size] = struct.pack(">I", zlib.crc32(out[:header_size - 4]) & 0xffffffff)
    return bytes(out)


def reject(unpack, packet):
    try:
        unpack(packet)
    except ValueError:
        return
    raise AssertionError("corrupted or truncated protected packet was accepted")


def main():
    data = bytes((i * 137 + 31) % 256 for i in range(8000))
    spec = {"sha256": hashlib.sha256(data).hexdigest()}
    for tile in (False, True):
        states, meta = build_packets(data, b"crc.bin", tiles=tile)
        packets = [p for state in states for p in state] if tile else states
        unpack = unpack_tile if tile else unpack_header
        header_size = TILE_HEADER_SIZE if tile else HEADER_SIZE
        assert packets[0][14 if tile else 16] & PAYLOAD_CRC, "new packets must protect payload"
        parsed = unpack(packets[0])
        assert parsed["k"] == meta["k"]
        damaged = bytearray(packets[0])
        damaged[header_size + 7] ^= 0x40
        reject(unpack, bytes(damaged))
        reject(unpack, packets[0][:-1])
        old = legacy(packets[0], tile)
        assert unpack(old)["k"] == meta["k"]
        spec["tile" if tile else "mono"] = {
            "packets": [p.hex() for p in packets[:meta["k"]]],
            "damaged": bytes(damaged).hex(),
            "truncated": packets[0][:-1].hex(),
            "legacy": old.hex(),
        }
    with tempfile.TemporaryDirectory() as work:
        path = pathlib.Path(work) / "payload-crc.json"
        path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests/test_vd04_payload_crc.js"), str(path)], check=True)


if __name__ == "__main__":
    main()
