"""Compare repair maps under identical seeded erasures; cross-check real packets in JS."""
import hashlib
import json
import pathlib
import random
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, FLAG_STRIPED, HEADER_SIZE, FountainDecoder, fountain_neighbors, unpack_header
from vd04 import build_packets


def simulated(k, extra, session, lost, flags):
    have = {i for i in range(k) if i not in lost}
    equations = [set(fountain_neighbors(esi, k, session, flags))
                 for esi in range(k, k + extra) if esi not in lost]
    while True:
        discovered = {next(iter(equation - have)) for equation in equations if len(equation - have) == 1} - have
        if not discovered:
            return len(have) == k
        have.update(discovered)


def main():
    size = 120000
    data = bytes((i * 13 + size) % 256 for i in range(size))
    digest = hashlib.sha256(data).hexdigest()
    specs = {}
    for striped in (False, True):
        packets, meta = build_packets(data, b"loss.bin", overhead=0.35, striped=striped)
        decoder = FountainDecoder(meta["k"], meta["symbol_size"], len(data))
        for esi, packet in enumerate(packets):
            if esi % 8 == 0:
                continue
            header = unpack_header(packet)
            assert bool(header["flags"] & FLAG_STRIPED) == striped
            decoder.add(header["esi"], packet[HEADER_SIZE:], header["session"], header["flags"])
        assert decoder.complete() == striped
        if striped:
            assert decoder.assemble() == data
        specs["striped" if striped else "legacy"] = [p.hex() for p in packets]
    counts = []
    for k in (26, 65, 200):
        extra = max(8, round(k * 0.35))
        old = new = 0
        for i in range(300):
            rng = random.Random(90210 + i * 7111 + k)
            session = rng.randrange(1, 2 ** 32)
            lost = {j for j in range(k + extra) if rng.random() < 0.125}
            old += simulated(k, extra, session, lost, 0)
            new += simulated(k, extra, session, lost, FLAG_STRIPED)
        assert new > old, (k, old, new)
        counts.append({"k": k, "extra": extra, "legacy": old, "striped": new, "trials": 300})
    specs["sha256"] = digest
    with tempfile.TemporaryDirectory() as directory:
        path = pathlib.Path(directory) / "fixture.json"
        path.write_text(json.dumps(specs), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests/test_vd04_striped.js"), str(path)], check=True)
        # The command line must refuse to silently encode the old format.
        fixture = pathlib.Path(directory) / "input.bin"
        fixture.write_bytes(data[:8])
        result = subprocess.run([sys.executable, str(ROOT / "sender/encoder.py"), str(fixture), str(pathlib.Path(directory) / "out.mp4"), "--profile", "vd03", "--striped"], capture_output=True, text=True)
        assert result.returncode != 0 and "--striped requires --profile vd04" in result.stderr, result.stderr
    print(json.dumps({"ok": True, "model": "independent 12.5% symbol erasures; seeded graph peeling, not optical", "results": counts}))


if __name__ == "__main__":
    main()
