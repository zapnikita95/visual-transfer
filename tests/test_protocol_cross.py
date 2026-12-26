import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, FountainDecoder, encode_symbol, fountain_neighbors, pack_header, session_from_digest, split_symbols


def main():
    data = bytes((i * 19 + 7) % 256 for i in range(12000))
    name = b"cross.bin"
    digest = hashlib.sha256(data).digest()
    session = session_from_digest(digest)
    sources = split_symbols(data, CAP)
    k = len(sources)
    header = pack_header(
        profile=1, session=session, esi=0, k=k, symbol_size=CAP, flags=1,
        file_size=len(data), digest=digest, name=name,
    )
    cases = []
    for esi in list(range(k)) + [k, k + 1, k + 3, k + 7]:
        cases.append({"esi": esi, "k": k, "session": session, "neighbors": fountain_neighbors(esi, k, session)})
    symbols = []
    decoder = FountainDecoder(k, CAP, len(data))
    for esi in range(k + 6):
        payload = encode_symbol(sources, esi, session)
        decoder.add(esi, payload, session)
        symbols.append({"esi": esi, "hex": payload.hex()})
    assert decoder.complete()
    assert decoder.assemble() == data
    spec = {
        "cases": cases,
        # The receiver validates a complete packet before returning a symbol.
        # This is a legacy header-only CRC packet with the original payload.
        "header_hex": (header + encode_symbol(sources, 0, session)).hex(),
        "name": name.decode(),
        "k": k,
        "file_size": len(data),
        "symbol_size": CAP,
        "session": session,
        "symbols": symbols,
        "file_hex": data.hex(),
    }
    with tempfile.TemporaryDirectory() as work:
        path = pathlib.Path(work) / "spec.json"
        path.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "test_protocol_cross.js"), str(path)], check=True)


if __name__ == "__main__":
    main()
