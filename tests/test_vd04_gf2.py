"""VD04 GF(256) two-parity group checks, including every two-erasure pair."""
import hashlib
import itertools
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, HEADER_SIZE, FLAG_GF2, FountainDecoder, unpack_header
from vd04 import build_packets


def main():
    data = bytes((i * 31 + 17) % 256 for i in range(7 * CAP - 3))
    packets, meta = build_packets(data, b"gf.bin", overhead=.35, gf2=True)
    assert meta["k"] == 7 and meta["gf2"]
    for missing in itertools.combinations(range(7), 2):
        dec = FountainDecoder(meta["k"], CAP, len(data))
        for esi in list(range(7)) + [7, 8]:
            if esi in missing:
                continue
            p = unpack_header(packets[esi])
            assert p["flags"] & FLAG_GF2
            dec.add(esi, packets[esi][HEADER_SIZE:], p["session"], p["flags"])
        assert dec.complete() and dec.assemble() == data, missing
    # With only one parity and two missing, the receiver must remain incomplete.
    dec = FountainDecoder(meta["k"], CAP, len(data))
    for esi in [0, 1, 2, 3, 4, 7]:
        p = unpack_header(packets[esi])
        dec.add(esi, packets[esi][HEADER_SIZE:], p["session"], p["flags"])
    assert not dec.complete()
    with tempfile.TemporaryDirectory() as d:
        p = pathlib.Path(d) / "fixture.json"
        p.write_text(json.dumps({"packets": [p.hex() for p in packets], "sha256": hashlib.sha256(data).hexdigest()}), encoding="utf8")
        subprocess.run(["node", str(ROOT / "tests/test_vd04_gf2.js"), str(p)], check=True)
    print(json.dumps({"ok":True,"group":7,"parity":2,"all_two_erasure_pairs":21,"one_parity_two_losses":"incomplete"}))


if __name__ == "__main__":
    main()
