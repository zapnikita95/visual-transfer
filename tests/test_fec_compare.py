import hashlib
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sender"))
from protocol import CAP, FountainDecoder, encode_symbol, session_from_digest, split_symbols
from vd04 import build_packets


def fountain_recover(size, overhead, drop_every):
    data = bytes((i * 13 + size) % 256 for i in range(size))
    session = session_from_digest(hashlib.sha256(data).digest())
    sources = split_symbols(data, CAP)
    decoder = FountainDecoder(len(sources), CAP, len(data))
    extra = max(8, int(round(len(sources) * overhead)))
    accepted = 0
    for esi in range(len(sources) + extra):
        if drop_every and esi % drop_every == 0:
            continue
        decoder.add(esi, encode_symbol(sources, esi, session), session)
        accepted += 1
        if decoder.complete():
            break
    return decoder.complete() and decoder.assemble() == data, accepted, len(sources)


def main():
    results = []
    for overhead in (0.10, 0.20, 0.30):
        ok, accepted, k = fountain_recover(120000, overhead, 0)
        loss_ok, loss_accepted, _ = fountain_recover(120000, max(overhead, 0.35), 8)
        results.append({"scheme": "lt-fountain", "overhead": overhead, "ok": ok, "accepted": accepted, "k": k, "loss_overhead": max(overhead, 0.35), "loss_ok": loss_ok, "loss_accepted": loss_accepted})
        assert ok, overhead
    packets, meta = build_packets(bytes(range(256)) * 40, b"cmp.bin", overhead=0.10, inner="none")
    assert meta["symbol_size"] > CAP
    packets_h, meta_h = build_packets(bytes(range(256)) * 40, b"cmp.bin", overhead=0.10, inner="hamming")
    assert meta_h["symbol_size"] == CAP
    packets_c, meta_c = build_packets(bytes(range(256)) * 40, b"cmp.bin", overhead=0.10, colors=4)
    assert meta_c["symbol_size"] > CAP
    print(json.dumps({
        "required_clean_ok": all(r["ok"] for r in results),
        "all_loss_cases_ok": all(r["loss_ok"] for r in results),
        "fountain": results,
        "raw_symbol": meta["symbol_size"],
        "hamming_symbol": meta_h["symbol_size"],
        "color_symbol": meta_c["symbol_size"],
        "raptorq": "not implemented; LT fountain is the measured outer code",
        "note": "software loss model only, not a camera benchmark",
    }))


if __name__ == "__main__":
    main()
