"""The header must guide a subpixel retry without weakening the payload CRC."""
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'sender'))
from vd04 import build_packets, render_transfer
from protocol import HEADER_SIZE


def main():
    data = bytes((i * 31 + 7) % 256 for i in range(1000))
    packets, meta = build_packets(data, b'test.bin', overhead=.4, grid='256x144', gf12=True)
    image = render_transfer(packets[:1], meta)[0].rotate(90, expand=True)
    image = image.resize((675, 1200), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(.9))
    with tempfile.TemporaryDirectory() as temp:
        root = pathlib.Path(temp)
        frame = root / 'frame.rgba'
        frame.write_bytes(image.convert('RGBA').tobytes())
        spec = root / 'spec.json'
        spec.write_text(json.dumps({'width':675, 'height':1200, 'frames':[str(frame)],
                                    'sha256':hashlib.sha256(data).hexdigest(), 'drop':[]}), encoding='utf8')
        subprocess.run(['node', str(ROOT / 'tests/decode_vd04_frames.js'), str(spec)], check=True)
        damaged = bytearray(packets[0])
        damaged[HEADER_SIZE + 7] ^= 0x40
        broken = render_transfer([bytes(damaged)], meta)[0].rotate(90, expand=True)
        broken = broken.resize((675, 1200), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(.9))
        frame.write_bytes(broken.convert('RGBA').tobytes())
        failed = subprocess.run(['node', str(ROOT / 'tests/decode_vd04_frames.js'), str(spec)], capture_output=True, text=True)
        assert failed.returncode != 0, 'damaged payload passed the retry and CRC'
        assert 'headerProbe: true' in failed.stderr, 'a damaged block should expose the header probe'
        print('Damaged payload remains rejected: PASS')


if __name__ == '__main__':
    main()
