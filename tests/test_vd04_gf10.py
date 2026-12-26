"""VD04 Cauchy-32+10: byte-exact, matrix boundaries and seeded loss comparison."""
import hashlib
import json
import pathlib
import random
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, HEADER_SIZE, FLAG_GF10, FLAG_GF12, FountainDecoder, fountain_neighbors, unpack_header
from vd04 import build_packets


def model(k, extra, session, lost, kind):
    have = {i for i in range(k) if i not in lost}
    equations, groups = [], (k + 31) // 32
    parity = {}
    for esi in range(k, k + extra):
        if esi in lost:
            continue
        offset = esi - k
        parity_count = 12 if kind == "gf12" else 10
        if kind in ("gf10", "gf12") and offset < parity_count * groups:
            parity.setdefault(offset % groups, set()).add(offset // groups)
        else:
            flags = 16 if kind == "striped" else 0
            equations.append(set(fountain_neighbors(esi, k, session, flags)))
    while True:
        discovered = {next(iter(eq - have)) for eq in equations if len(eq - have) == 1} - have
        for group, repairs in parity.items():
            missing = set(range(group, k, groups)) - have
            if len(missing) <= len(repairs):
                discovered |= missing
        if not discovered - have:
            return len(have) == k
        have |= discovered


def run_fixture(data, losses, use_repair=None, overhead=.35, gf12=False):
    start = time.perf_counter()
    packets, meta = build_packets(data, b"matrix.bin", overhead=overhead, gf10=not gf12, gf12=gf12)
    encoded = time.perf_counter() - start
    decoder = FountainDecoder(meta["k"], CAP, len(data))
    start = time.perf_counter()
    received = []
    for esi, packet in enumerate(packets):
        if esi in losses or (use_repair is not None and esi >= meta["k"] and esi not in use_repair):
            continue
        h = unpack_header(packet)
        assert h["flags"] & (FLAG_GF12 if gf12 else FLAG_GF10)
        decoder.add(esi, packet[HEADER_SIZE:], h["session"], h["flags"])
        received.append(packet.hex())
    elapsed = time.perf_counter() - start
    ok = decoder.complete() and decoder.assemble() == data
    return packets, meta, received, ok, encoded, elapsed


def main():
    data = bytes((i * 37 + 11) % 256 for i in range(CAP * 32 - 13))
    cases = [
        (set(range(10)), set(range(32, 42)), True),
        (set(range(10)), set(range(32, 41)), False),
        ({1, 5, 8, 12, 19, 24, 31}, {32 + i for i in (0, 1, 3, 4, 5, 7, 9)}, True),
        (set(range(11)), set(range(32, 42)), False),
    ]
    specs = []
    for lost, repairs, expected in cases:
        packets, meta, received, ok, enc, dec = run_fixture(data, lost, repairs)
        assert ok == expected, (lost, repairs, ok)
        specs.append({"packets": received, "expected": expected, "sha256": hashlib.sha256(data).hexdigest()})
    # Crossing the 32-source group boundary: ten losses in each of two groups.
    data33 = bytes((i * 59 + 13) % 256 for i in range(CAP * 33 - 7))
    lost33 = set(range(20))
    _, meta33, received33, ok33, _, _ = run_fixture(data33, lost33, set(range(33, 53)), overhead=.65)
    assert meta33["k"] == 33 and ok33
    specs.append({"packets":received33,"expected":True,"sha256":hashlib.sha256(data33).hexdigest()})
    # Corruption is rejected before algebra or file output.
    damaged = bytearray(packets[0]); damaged[HEADER_SIZE + 7] ^= 1
    try:
        unpack_header(bytes(damaged))
        raise AssertionError("bad payload accepted")
    except ValueError:
        pass
    specs[0]["corrupt"] = bytes(damaged).hex()
    if "--large" in sys.argv:
        large = bytes((i * 19 + (i >> 9) + 13) & 255 for i in range(3_000_000))
        for seed, expected in ((91223, False), (91224, True)):
            rng = random.Random(seed)
            losses = {i for i in range(900) if rng.random() < .125}
            _, meta, received, ok, enc, dec = run_fixture(large, losses)
            assert ok == expected, (seed, ok)
            specs.append({"packets": received, "expected": expected, "sha256": hashlib.sha256(large).hexdigest(), "large": True})
            print(json.dumps({"seed":seed,"success":ok,"large_bytes":len(large),"k":meta["k"],"states":meta["states"],"lost":sum(i < meta["states"] for i in losses),"encode_seconds":round(enc,3),"python_decode_seconds":round(dec,3)}), flush=True)
    k, extra = 642, max(8, round(642 * .35))
    counts = {name: 0 for name in ("legacy", "striped", "gf10")}
    for i in range(300):
        r = random.Random(90210 + i * 7111 + k)
        session = r.randrange(1, 2 ** 32)
        lost = {j for j in range(k + extra) if r.random() < .125}
        for name in counts:
            counts[name] += model(k, extra, session, lost, name)
    assert counts["gf10"] > counts["striped"]
    with tempfile.TemporaryDirectory() as d:
        p = pathlib.Path(d) / "fixture.json"
        p.write_text(json.dumps(specs), encoding="utf8")
        subprocess.run(["node", str(ROOT / "tests/test_vd04_gf10.js"), str(p)], check=True)
    print(json.dumps({"ok":True,"model":"independent 12.5% seeded symbol erasures, not camera","trials":300,"k":k,"extra":extra,"results":counts}))


if __name__ == "__main__":
    main()
