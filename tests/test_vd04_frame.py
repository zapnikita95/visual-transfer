import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from vd04 import build_packets, render_packet


def rgba_bytes(image: Image.Image) -> bytes:
    return image.convert("RGBA").tobytes()


def main():
    data = bytes((i * 41 + 3) % 256 for i in range(9000))
    name = b"frame.bin"
    packets, meta = build_packets(data, name, overhead=0.3)
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        frames = []
        for i, packet in enumerate(packets):
            raw = work / f"f{i}.rgba"
            raw.write_bytes(rgba_bytes(render_packet(packet)))
            frames.append(str(raw))
        spec = {
            "width": 1600,
            "height": 900,
            "frames": frames,
            "sha256": hashlib.sha256(data).hexdigest(),
            "drop": [1],
            "start_at": 2,
        }
        spec_path = work / "spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)
        print(json.dumps({"ok": True, "frames": len(frames), "k": meta["k"]}))


if __name__ == "__main__":
    main()
