import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from vd04 import build_packets, render_transfer


def main():
    data = bytes((i * 7 + 1) % 256 for i in range(6000))
    packets, meta = build_packets(data, b"color.bin", overhead=0.35, colors=4)
    frames = render_transfer(packets, meta)
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        paths = []
        for i, image in enumerate(frames):
            raw = work / f"c{i}.rgba"
            raw.write_bytes(image.convert("RGBA").tobytes())
            paths.append(str(raw))
        spec = {
            "width": 1600,
            "height": 900,
            "frames": paths,
            "sha256": hashlib.sha256(data).hexdigest(),
            "start_at": 1,
            "drop": [0],
            "colors": 4,
        }
        spec_path = work / "spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)
        print(json.dumps({"ok": True, "symbol_size": meta["symbol_size"], "frames": len(frames)}))


if __name__ == "__main__":
    main()
