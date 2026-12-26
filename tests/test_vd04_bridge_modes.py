"""Verify FEC identity at the simulated native JSON-to-scan boundary."""
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from vd04 import build_packets


def main():
    data = bytes((i * 17 + 1) % 256 for i in range(9500))
    fixtures = {}
    for mode in ("legacy", "striped", "gf2", "gf10", "gf12"):
        options = {} if mode == "legacy" else {mode: True}
        packets, meta = build_packets(data, b"bridge.bin", overhead=.4, **options)
        assert meta["k"] == 3
        fixtures[mode] = [packet.hex() for packet in packets[:2]]
    with tempfile.TemporaryDirectory() as d:
        spec = pathlib.Path(d)/"spec.json"
        spec.write_text(json.dumps(fixtures), encoding="utf8")
        subprocess.run(["node", str(ROOT/"tests/test_vd04_bridge_modes.js"), str(spec)], check=True)


if __name__ == "__main__":
    main()
