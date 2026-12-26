import hashlib
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]


def main():
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        fixture = work / "clip.bin"
        carrier = work / "clip.mp4"
        data = bytes((i * 29 + 11) % 256 for i in range(14000))
        fixture.write_bytes(data)
        expected = hashlib.sha256(data).hexdigest()
        subprocess.run(
            [sys.executable, str(ROOT / "sender" / "encoder.py"), str(fixture), str(carrier), "--profile", "vd04", "--gf12" if "--gf12" in sys.argv else "--gf10" if "--gf10" in sys.argv else "--gf2" if "--gf2" in sys.argv else "--striped", "--fps", "4", "--overhead", "0.3"],
            check=True,
        )
        raw_path = work / "frames.rgba"
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(carrier), "-vf", "fps=4,scale=1600:900:flags=neighbor,format=rgba", "-f", "rawvideo", str(raw_path)],
            check=True,
        )
        blob = raw_path.read_bytes()
        frame_size = 1600 * 900 * 4
        frames = []
        for i in range(0, len(blob), frame_size):
            chunk = blob[i : i + frame_size]
            if len(chunk) < frame_size:
                break
            frame_path = work / f"f{i // frame_size:03d}.rgba"
            frame_path.write_bytes(chunk)
            frames.append(frame_path)
        spec = {
            "width": 1600,
            "height": 900,
            "frames": [str(p) for p in frames],
            "sha256": expected,
            "drop": [0, 2],
            "start_at": 1,
        }
        spec_path = work / "spec.json"
        spec_path.write_text(__import__("json").dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "decode_vd04_frames.js"), str(spec_path)], check=True)


if __name__ == "__main__":
    main()
