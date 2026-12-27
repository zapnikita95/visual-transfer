"""Single-block Cauchy: arbitrary losses, cold start and strict boundaries."""
import hashlib
import json
import pathlib
import random
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import FountainDecoder, HEADER_SIZE, MODE_GLOBAL, unpack_header
from vd04 import build_packets


def main():
    data = random.Random(315).randbytes(314350)
    packets, meta = build_packets(data, b"original.png", grid="256x144", overhead=.4, gf_global=True)
    assert (meta["k"], len(packets)) == (107, 150)
    cases = []
    for loss in [range(43), range(60,103), range(107,150),
                 random.Random(12).sample(range(150), 43), range(44)]:
        dec = FountainDecoder(meta["k"], meta["symbol_size"], len(data))
        received = []
        for i in reversed(range(150)):
            if i in loss:
                continue
            packet = packets[i]
            h = unpack_header(packet)
            assert h["flags"] & 240 == MODE_GLOBAL
            dec.add(i, packet[HEADER_SIZE:], h["session"], h["flags"])
            received.append(packet.hex())
        received.insert(1, received[0])
        assert dec.complete() == (len(loss) == 43)
        if dec.complete():
            assert dec.assemble() == data
        cases.append(dict(packets=received, expected=dec.complete(), flag=MODE_GLOBAL,
                          sha256=hashlib.sha256(data).hexdigest()))
    for bad in [dict(tiles=True), dict(gf12=True), dict(overhead=1.1)]:
        try:
            build_packets(data, b"x", gf_global=True, **bad)
        except ValueError:
            continue
        raise AssertionError(bad)
    with tempfile.TemporaryDirectory() as temp:
        spec = pathlib.Path(temp) / "spec.json"
        spec.write_text(json.dumps(cases), encoding="utf8")
        subprocess.run(["node", str(ROOT/"tests/test_vd04_gf10.js"), str(spec)], check=True)


if __name__ == "__main__":
    main()
