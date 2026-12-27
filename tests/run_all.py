import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
TESTS = [
    "tests/test_protocol_cross.py",
    "tests/test_vd04_payload_crc.py",
    "tests/test_vd04_native_crc.py",
    "tests/test_vd04_striped.py",
    "tests/test_vd04_gf2.py",
    "tests/test_vd04_gf10.py",
    "tests/test_vd04_gf12.py",
    "tests/test_vd04_global.py",
    "tests/test_vd04_bridge_modes.py",
    "tests/test_vd04_stream.py",
    "tests/test_vd04_schedule.py",
    "tests/test_vd04_alignment.py",
    "tests/test_vd04_frame.py",
    "tests/test_vd04_limits.py",
    "tests/test_end_to_end.py",
    "tests/test_vd04_mp4.py",
    "tests/test_vd04_tiles.py",
    "tests/test_vd04_color.py",
    "tests/test_vd04_optical.py",
    "tests/test_fec_compare.py",
    "tests/test_vd04_grid.py",
]


def main():
    for test in TESTS:
        print("==", test)
        subprocess.run([sys.executable, str(ROOT / test)], check=True)
    print("== tests/test_live_feedback.js")
    subprocess.run(["node", str(ROOT / "tests/test_live_feedback.js")], check=True)
    print("== tests/test_locator_corners.js")
    subprocess.run(["node", str(ROOT / "tests/test_locator_corners.js")], check=True)
    print("All required tests passed. Review optical and loss diagnostics above separately.")


if __name__ == "__main__":
    main()
