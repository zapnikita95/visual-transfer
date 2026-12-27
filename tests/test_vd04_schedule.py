"""A repeated capture cadence should not erase one entire FEC group."""
import pathlib
import random
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'sender'))
from protocol import HEADER_SIZE, FountainDecoder, unpack_header
from vd04 import build_packets, transmission_order


def main():
    data = random.Random(2026).randbytes(314350)
    packets, meta = build_packets(data, b'test.bin', overhead=.40, grid='256x144', gf12=True)
    ordered = transmission_order(packets, meta['session'], True)
    assert ordered == transmission_order(packets, meta['session'], True)
    assert sorted(unpack_header(p)['esi'] for p in ordered) == list(range(len(packets)))
    results = []
    for sequence in (packets, ordered):
        decoder = FountainDecoder(meta['k'], meta['symbol_size'], len(data))
        for index, packet in enumerate(sequence):
            if index % 8 == 0:
                continue
            header = unpack_header(packet)
            decoder.add(header['esi'], packet[HEADER_SIZE:], header['session'], header['flags'])
        results.append(decoder.complete() and decoder.assemble() == data)
    assert results == [False, True], results
    print('Repeated loss schedule: sequential incomplete, spread exact SHA-equivalent bytes: PASS')


if __name__ == '__main__':
    main()
