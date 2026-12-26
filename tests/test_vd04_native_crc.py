"""Check sender packets against the real Android native parser on the JVM."""
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from vd04 import build_packets
from test_vd04_payload_crc import legacy


def main():
    if not shutil.which("javac") or not shutil.which("java"):
        print("SKIP native parser CRC check: JDK not available")
        return
    data = bytes((i * 7 + 23) % 256 for i in range(9000))
    packets, _ = build_packets(data, b"native.bin")
    clean = packets[0]
    damaged = bytearray(clean)
    damaged[128] ^= 0x40
    with tempfile.TemporaryDirectory() as directory:
        work = pathlib.Path(directory)
        paths = [work / name for name in ("clean.bin", "damaged.bin", "truncated.bin", "legacy.bin")]
        for path, value in zip(paths, (clean, damaged, clean[:-1], legacy(clean, False))):
            path.write_bytes(value)
        subprocess.run([
            "javac", "-encoding", "UTF-8", "-d", str(work),
            str(ROOT / "app/src/main/java/ru/visualscan/Vd04Decoder.java"),
            str(ROOT / "tests/NativeCrcCheck.java"),
        ], check=True)
        subprocess.run(["java", "-cp", str(work), "ru.visualscan.NativeCrcCheck", *(str(p) for p in paths)], check=True)


if __name__ == "__main__":
    main()
