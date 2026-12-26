import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image, ImageEnhance, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from vd04 import build_packets, render_transfer


def distort(image: Image.Image) -> Image.Image:
    w, h = image.size
    return image.transform(
        (w, h),
        Image.Transform.QUAD,
        (0.04 * w, 0.03 * h, 0.02 * w, 0.95 * h, 0.98 * w, 0.97 * h, 0.96 * w, 0.02 * h),
        Image.Resampling.BICUBIC,
        fillcolor=255,
    )


def run_case(name, frames, data, width, height, allow_fail=False):
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        paths = []
        for i, image in enumerate(frames):
            raw = work / f"{name}{i}.rgba"
            raw.write_bytes(image.convert("RGBA").tobytes())
            paths.append(str(raw))
        spec = {
            "width": width,
            "height": height,
            "frames": paths,
            "sha256": hashlib.sha256(data).hexdigest(),
            "start_at": 1,
            "drop": [2],
            "allow_locate_fail": allow_fail,
            "allow_decode_fail": allow_fail,
        }
        spec_path = work / "spec.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)


def main():
    data = bytes((i * 11 + 5) % 256 for i in range(7000))
    packets, meta = build_packets(data, b"optical.bin", overhead=0.4)
    frames = render_transfer(packets, meta)
    blurred = [frame.filter(ImageFilter.GaussianBlur(radius=0.6)) for frame in frames]
    noisy = [ImageEnhance.Brightness(frame).enhance(0.92) for frame in frames]
    perspective = [distort(frame) for frame in frames]
    rotated = [frame.rotate(90, expand=True, fillcolor=255) for frame in frames]
    results = {}
    for name, case_frames, width, height, required in (
        ("clean", frames, 1600, 900, True),
        ("blur", blurred, 1600, 900, False),
        ("dark", noisy, 1600, 900, False),
        ("persp", perspective, 1600, 900, False),
        ("rot90", rotated, 900, 1600, False),
    ):
        try:
            run_case(name, case_frames, data, width, height, allow_fail=not required)
            results[name] = "pass"
        except subprocess.CalledProcessError:
            results[name] = "fail"
            if required:
                raise
    print(json.dumps({"required_ok": results["clean"] == "pass", "all_cases_ok": all(v == "pass" for v in results.values()), "cases": results}))


if __name__ == "__main__":
    main()
