import hashlib
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, FountainDecoder, encode_symbol, session_from_digest, split_symbols


def roundtrip(size):
    data = bytes((i * 17 + size) % 256 for i in range(size))
    digest = hashlib.sha256(data).digest()
    session = session_from_digest(digest)
    sources = split_symbols(data, CAP)
    decoder = FountainDecoder(len(sources), CAP, len(data))
    # Start mid-stream and skip some systematic symbols.
    order = list(range(3, len(sources) + 12)) + list(range(0, 3))
    for esi in order:
        decoder.add(esi, encode_symbol(sources, esi, session), session)
        if decoder.complete():
            break
    assert decoder.complete(), size
    assert decoder.assemble() == data
    assert hashlib.sha256(decoder.assemble()).digest() == digest


def main():
    roundtrip(30000)
    roundtrip(3_000_000)
    roundtrip(3 * 1024 * 1024)
    print("limits ok")


if __name__ == "__main__":
    main()
