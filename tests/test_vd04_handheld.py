"""Replay one 10-second 15-state/s VD04 MP4 through a moving portrait view.

Pass --assets repeatedly to compare checkouts on exactly the same frames.
The last checkout must reconstruct the file. This is an offline optical
test, with processing cost reported separately from source presentation time.
"""
import argparse
import hashlib
import json
import math
import re
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
W, H = 720, 1280
STATES, RATE = 150, 15


def handheld(image, i):
    # A moving camera sees the full display at a slight angle. Inverse map
    # output to the 90-degree rotated display with one resampling operation.
    cx = W / 2 + 19 * math.sin(i * .18) + 3.7 * math.sin(i * 2.3)
    cy = H / 2 + 25 * math.sin(i * .12) + 4.1 * math.cos(i * 1.8)
    angle = .032 * math.sin(.14 * i) + .005 * math.cos(1.4 * i)
    scale = .70 + .025 * math.sin(.085 * i)
    a, b = math.cos(angle) / scale, math.sin(angle) / scale
    g = (.04 + .008 * math.cos(.2 * i)) / W
    h = .032 * math.sin(.08 * i) / H
    d = 1 - g * cx - h * cy
    x, y = image.width / 2, image.height / 2
    coeffs = ((a + x*g) / d, (b + x*h) / d, x - (a*cx + b*cy) / d,
              (y*g - b) / d, (a + y*h) / d, y + (b*cx - a*cy) / d, g / d, h / d)
    view = image.transform((W, H), Image.Transform.PERSPECTIVE, coeffs,
                           Image.Resampling.BILINEAR, fillcolor=180)
    return view.filter(ImageFilter.GaussianBlur(.9 + .12 * math.sin(i * .7)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mp4", type=Path)
    parser.add_argument("--sha256", required=True, help="SHA-256 of original payload")
    parser.add_argument("--assets", type=Path, action="append", help="directory with protocol.js and locate.js")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-fA-F0-9]{64}", args.sha256):
        parser.error("--sha256 requires 64 hexadecimal characters")
    options = {}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = subprocess.SW_HIDE
        options.update(creationflags=subprocess.CREATE_NO_WINDOW, startupinfo=si)
    with tempfile.TemporaryDirectory(prefix="handheld-") as temp:
        fixture = Path(temp) / "frames.gray"
        cmd = ["ffmpeg", "-v", "error", "-i", str(args.mp4), "-vf",
               f"fps={RATE},scale=1600:900,transpose=2,format=gray", "-threads", "1",
               "-f", "rawvideo", "-pix_fmt", "gray", "-"]
        digest = hashlib.sha256()
        with subprocess.Popen(cmd, stdout=subprocess.PIPE, **options) as video, fixture.open("wb") as frames:
            for i in range(STATES):
                raw = video.stdout.read(900 * 1600)
                if len(raw) != 900 * 1600:
                    raise ValueError(f"short input at state {i}")
                if i % 8:
                    data = handheld(Image.frombytes("L", (900, 1600), raw), i).tobytes()
                    digest.update(data)
                    frames.write(data)
            if video.stdout.read(1) or video.wait():
                raise ValueError("expected one ten-second MP4")
        print(json.dumps({"fixtureSHA256": digest.hexdigest(), "states": STATES, "fps": RATE}), flush=True)
        spec = json.dumps(dict(width=W, height=H, states=STATES, fps=RATE, sha256=args.sha256.lower()))
        for assets in args.assets or [ROOT / "app/src/main/assets"]:
            result = subprocess.run(["node", str(ROOT / "tests/handheld.js"), str(assets.resolve()),
                                     str(fixture), spec], capture_output=True, text=True, **options)
            print(result.stdout.strip(), flush=True)
            if result.stderr:
                print(result.stderr.strip(), flush=True)
            if result.returncode not in (0, 2):
                result.check_returncode()
        raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
