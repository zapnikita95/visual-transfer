"""A long transfer must render only the frames requested by the video writer."""
import pathlib
import sys
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'sender'))
import vd04


def main():
    packets, meta = vd04.build_packets(b'x' * 16000, b'stream.bin')
    with patch.object(vd04, 'render_packet', wraps=vd04.render_packet) as render:
        frames = vd04.iter_render_transfer(packets, meta)
        assert render.call_count == 0, 'frames rendered before consumption'
        first = next(frames)
        assert render.call_count == 1, 'consuming one frame rendered more than one'
        assert first.tobytes() == vd04.render_packet(packets[0], profile=meta['profile']).tobytes()
    assert len(list(vd04.iter_render_transfer(packets, meta))) == len(packets)
    print('streaming frame generation: PASS')


if __name__ == '__main__':
    main()
