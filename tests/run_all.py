import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
TESTS = [
    "tests/test_protocol_cross.py",
    "tests/test_vd04_frame.py",
    "tests/test_vd04_limits.py",
    "tests/test_end_to_end.py",
    "tests/test_vd04_mp4.py",
]


def main():
    for test in TESTS:
        print("==", test)
        subprocess.run([sys.executable, str(ROOT / test)], check=True)
    print("all tests passed")


if __name__ == "__main__":
    main()
