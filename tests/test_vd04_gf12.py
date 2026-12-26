"""Opt-in VD04 Cauchy 32+12: exact data, limits, mixed modes and loss model."""
import hashlib
import json
import pathlib
import random
import subprocess
import sys
import tempfile

from test_vd04_gf10 import CAP, HEADER_SIZE, model, run_fixture, unpack_header

ROOT = pathlib.Path(__file__).resolve().parents[1]


def main():
    data = bytes((i * 37 + 11) % 256 for i in range(CAP * 32 - 13))
    scenarios = [
        (set(range(12)), set(range(32, 44)), True),
        (set(range(12)), set(range(32, 43)), False),
        (set(range(13)), set(range(32, 44)), False),
        ({1, 3, 4, 8, 12, 17, 23, 31}, {32 + i for i in (0, 1, 3, 5, 7, 8, 10, 11)}, True),
    ]
    specs = []
    for lost, repairs, expected in scenarios:
        packets, meta, received, ok, _, _ = run_fixture(data, lost, repairs, overhead=.40, gf12=True)
        assert meta["gf12"] and ok == expected, (lost, ok)
        specs.append({"packets":received,"expected":expected,"sha256":hashlib.sha256(data).hexdigest(),"flag":128})
    data33 = bytes((i * 59 + 13) % 256 for i in range(CAP * 33 - 7))
    _, meta33, received33, ok33, _, _ = run_fixture(data33, set(range(24)), set(range(33,57)), overhead=.75, gf12=True)
    assert meta33["k"] == 33 and ok33
    specs.append({"packets":received33,"expected":True,"sha256":hashlib.sha256(data33).hexdigest(),"flag":128})
    damaged = bytearray(packets[0]); damaged[HEADER_SIZE + 7] ^= 1
    try:
        unpack_header(bytes(damaged))
        raise AssertionError("corrupted symbol accepted")
    except ValueError:
        pass
    specs[0]["corrupt"] = bytes(damaged).hex()
    if "--large" in sys.argv:
        large = bytes((i * 19 + (i >> 9) + 13) & 255 for i in range(3_000_000))
        for seed, expected in ((91223, True), (91241, False)):
            rng = random.Random(seed)
            losses = {i for i in range(900) if rng.random() < .125}
            _, meta, received, ok, enc, dec = run_fixture(large, losses, overhead=.40, gf12=True)
            assert ok == expected, (seed, ok)
            specs.append({"packets":received,"expected":expected,"sha256":hashlib.sha256(large).hexdigest(),"large":True,"flag":128})
            print(json.dumps({"seed":seed,"success":ok,"bytes":len(large),"k":meta["k"],"states":meta["states"],"losses":sum(i<meta["states"] for i in losses),"encode_seconds":round(enc,3),"python_decode_seconds":round(dec,3)}),flush=True)
    k=642; extra=round(k*.40); counts={"gf10":0,"gf12":0}
    for i in range(300):
        rng=random.Random(90210+i*7111+k); session=rng.randrange(1,2**32)
        lost={j for j in range(k+extra) if rng.random()<.125}
        for scheme in counts:
            counts[scheme] += model(k, extra, session, lost, scheme)
    assert counts["gf12"] > counts["gf10"]
    with tempfile.TemporaryDirectory() as d:
        p=pathlib.Path(d)/"fixture.json";p.write_text(json.dumps(specs),encoding="utf8")
        subprocess.run(["node",str(ROOT/"tests/test_vd04_gf10.js"),str(p)],check=True)
    print(json.dumps({"ok":True,"model":"independent 12.5% seeded symbol erasures, not camera","trials":300,"k":k,"extra":extra,"results":counts}))


if __name__ == "__main__":
    main()
