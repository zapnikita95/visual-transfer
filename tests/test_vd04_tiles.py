import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import unpack_tile
from vd04 import build_packets, render_transfer


def main():
    data = bytes((i * 23 + 9) % 256 for i in range(8000))
    name = b"tiles.bin"
    packets, meta = build_packets(data, name, overhead=0.35, tiles=True)
    unpack_tile(packets[0][0])
    frames = render_transfer(packets, meta)
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        paths = []
        mixed = Image.new("L", frames[0].size)
        mixed.paste(frames[0].crop((0, 0, 1600, 450)), (0, 0))
        mixed.paste(frames[1].crop((0, 450, 1600, 900)), (0, 450))
        mixed_path = work / "mixed.rgba"
        mixed_path.write_bytes(mixed.convert("RGBA").tobytes())
        for i, image in enumerate(frames):
            raw = work / f"f{i}.rgba"
            raw.write_bytes(image.convert("RGBA").tobytes())
            paths.append(str(raw))
        spec = {
            "width": 1600,
            "height": 900,
            "frames": [str(mixed_path)] + paths,
            "sha256": hashlib.sha256(data).hexdigest(),
            "drop": [],
            "start_at": 0,
            "allow_decode_fail": True,
        }
        spec_path = work / "spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)
        print(json.dumps({"ok": True, "states": len(frames), "k": meta["k"], "symbol_size": meta["symbol_size"]}))


if __name__ == "__main__":
    main()
