import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import geometry_for
from vd04 import GRID_PROFILES, build_packets, render_transfer


def decode_grid(grid, data):
    packets, meta = build_packets(data, b"grid.bin", overhead=0.4, grid=grid)
    frames = render_transfer(packets, meta)
    geo = geometry_for(GRID_PROFILES[grid])
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        paths = []
        for i, image in enumerate(frames):
            raw = work / f"{grid}-{i}.rgba"
            raw.write_bytes(image.convert("RGBA").tobytes())
            paths.append(str(raw))
        spec = {
            "width": geo["canvas_w"],
            "height": geo["canvas_h"],
            "frames": paths,
            "sha256": hashlib.sha256(data).hexdigest(),
            "start_at": 1,
            "drop": [0],
        }
        spec_path = work / "spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)
    return meta["symbol_size"]


def main():
    data = bytes((i * 3 + 8) % 256 for i in range(5000))
    sizes = {grid: decode_grid(grid, data) for grid in ("256x144", "384x216", "480x270")}
    print(json.dumps({"ok": True, "symbol_size": sizes}))


if __name__ == "__main__":
    main()
