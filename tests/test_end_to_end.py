import hashlib
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]

def run():
    with tempfile.TemporaryDirectory() as work:
        fixture = pathlib.Path(work) / "fixture.bin"
        carrier = pathlib.Path(work) / "carrier.mp4"
        # Deterministic, non-sensitive data; spans 11 data chunks.
        data = bytes((i * 73 + i // 257) % 256 for i in range(30000))
        fixture.write_bytes(data)
        expected = hashlib.sha256(data).hexdigest()
        subprocess.run([sys.executable, str(ROOT / "sender" / "encoder.py"), str(fixture), str(carrier), "--fec2", "--fps", "3"], check=True)
        subprocess.run(["node", str(ROOT / "tests" / "decode_integration.js"), str(carrier), expected], check=True)

if __name__ == "__main__":
    run()
