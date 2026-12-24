"""Shared VD04 helpers: Hamming, CRC, fountain, geometry."""
from __future__ import annotations

import struct
import zlib

MAGIC = b"VD04"
VERSION = 1
PROFILE_MONO = 1
PROFILE_TILES = 2
PROFILE_COLOR4 = 3

COLS = 320
ROWS = 180
CELL = 4
ORIGIN_X = 160
ORIGIN_Y = 90
CANVAS_W = 1600
CANVAS_H = 900
HEADER_SIZE = 121
CAP = COLS * ROWS // 12 - HEADER_SIZE  # 4679
MAX_SIZE = 16 * 1024 * 1024
TILE_COLS = 4
TILE_ROWS = 2
TILE_W = COLS // TILE_COLS
TILE_H = ROWS // TILE_ROWS

PLACES = (3, 5, 6, 7, 9, 10, 11, 12)
HEADER = struct.Struct(">4sBBIHHHBBI32s63s")  # crc appended separately


def u32(value: int) -> int:
    return value & 0xFFFFFFFF


def encode_hamming_byte(value: int) -> list[int]:
    bits = [0] * 13
    for index, pos in enumerate(PLACES):
        bits[pos] = (value >> (7 - index)) & 1
    for parity in (1, 2, 4, 8):
        bits[parity] = sum(bits[k] for k in range(1, 13) if k & parity) % 2
    return bits[1:]


HAMMING_TABLE = [encode_hamming_byte(i) for i in range(256)]


def bytes_to_bits(payload: bytes) -> list[int]:
    bits: list[int] = []
    for byte in payload:
        bits.extend(HAMMING_TABLE[byte])
    if len(bits) > COLS * ROWS:
        raise ValueError("payload does not fit the VD04 grid")
    bits.extend([0] * (COLS * ROWS - len(bits)))
    return bits


def crc32(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


def pack_header(
    *,
    profile: int,
    session: int,
    esi: int,
    k: int,
    symbol_size: int,
    flags: int,
    file_size: int,
    digest: bytes,
    name: bytes,
) -> bytes:
    if not name or len(name) > 63:
        raise ValueError("UTF-8 filename must be 1..63 bytes")
    body = HEADER.pack(
        MAGIC,
        VERSION,
        profile,
        u32(session),
        esi,
        k,
        symbol_size,
        flags,
        len(name),
        file_size,
        digest,
        name.ljust(63, b"\0"),
    )
    return body + struct.pack(">I", crc32(body))


def unpack_header(raw: bytes) -> dict:
    if len(raw) < HEADER_SIZE:
        raise ValueError("short header")
    body, crc = raw[: HEADER_SIZE - 4], struct.unpack(">I", raw[HEADER_SIZE - 4 : HEADER_SIZE])[0]
    if crc32(body) != crc:
        raise ValueError("header crc mismatch")
    magic, version, profile, session, esi, k, symbol_size, flags, name_len, file_size, digest, namefield = HEADER.unpack(body)
    if magic != MAGIC or version != VERSION:
        raise ValueError("unsupported vd04 header")
    name = namefield[:name_len]
    return {
        "profile": profile,
        "session": session,
        "esi": esi,
        "k": k,
        "symbol_size": symbol_size,
        "flags": flags,
        "file_size": file_size,
        "digest": digest,
        "name": name,
    }


def session_from_digest(digest: bytes) -> int:
    return int.from_bytes(digest[:4], "big") or 1


def rng_seed(session: int, esi: int) -> int:
    state = u32(session ^ u32(esi * 0x9E3779B9) ^ 0xA5A5A5A5)
    return state or 1


def rng_next(state: int) -> int:
    state = u32(state)
    state ^= u32(state << 13)
    state ^= state >> 17
    state ^= u32(state << 5)
    return u32(state) or 1


def fountain_neighbors(esi: int, k: int, session: int) -> list[int]:
    if k < 1:
        raise ValueError("k must be positive")
    if esi < k:
        return [esi]
    state = rng_seed(session, esi)
    state = rng_next(state)
    # Mix: many degree-1/2 symbols so the peeler starts, plus a tail of larger degrees.
    pick = state % 100
    if pick < 18:
        degree = 1
    elif pick < 55:
        degree = 2
    elif pick < 80:
        degree = 3
    elif pick < 93:
        degree = 4 + (state % 4)
    else:
        degree = 8 + (state % max(1, min(24, k)))
    degree = max(1, min(k, degree))
    chosen: list[int] = []
    seen = set()
    while len(chosen) < degree:
        state = rng_next(state)
        index = state % k
        if index not in seen:
            seen.add(index)
            chosen.append(index)
    chosen.sort()
    return chosen


def split_symbols(data: bytes, symbol_size: int = CAP) -> list[bytes]:
    if not data:
        raise ValueError("empty file")
    symbols = []
    for offset in range(0, len(data), symbol_size):
        chunk = data[offset : offset + symbol_size]
        if len(chunk) < symbol_size:
            chunk = chunk + b"\0" * (symbol_size - len(chunk))
        symbols.append(chunk)
    return symbols


def xor_bytes(parts: list[bytes]) -> bytes:
    if not parts:
        raise ValueError("no parts")
    out = bytearray(parts[0])
    for part in parts[1:]:
        for i, value in enumerate(part):
            out[i] ^= value
    return bytes(out)


def encode_symbol(sources: list[bytes], esi: int, session: int) -> bytes:
    neighbors = fountain_neighbors(esi, len(sources), session)
    return xor_bytes([sources[i] for i in neighbors])


class FountainDecoder:
    def __init__(self, k: int, symbol_size: int, file_size: int):
        self.k = k
        self.symbol_size = symbol_size
        self.file_size = file_size
        self.sources: list[bytes | None] = [None] * k
        self.pending: dict[int, tuple[list[int], bytearray]] = {}
        self.have = 0

    def add(self, esi: int, payload: bytes, session: int) -> bool:
        if len(payload) != self.symbol_size:
            payload = payload[: self.symbol_size].ljust(self.symbol_size, b"\0")
        neighbors = fountain_neighbors(esi, self.k, session)
        data = bytearray(payload)
        reduced: list[int] = []
        for index in neighbors:
            known = self.sources[index]
            if known is None:
                reduced.append(index)
            else:
                for i, value in enumerate(known):
                    data[i] ^= value
        if not reduced:
            return False
        if len(reduced) == 1:
            self._install(reduced[0], bytes(data))
            self._peel()
            return True
        key = esi
        if key in self.pending:
            return False
        self.pending[key] = (reduced, data)
        return True

    def _install(self, index: int, data: bytes) -> None:
        if self.sources[index] is None:
            self.sources[index] = data
            self.have += 1

    def _peel(self) -> None:
        progressed = True
        while progressed:
            progressed = False
            done = []
            for esi, (neighbors, data) in self.pending.items():
                reduced = []
                buf = bytearray(data)
                for index in neighbors:
                    known = self.sources[index]
                    if known is None:
                        reduced.append(index)
                    else:
                        for i, value in enumerate(known):
                            buf[i] ^= value
                if not reduced:
                    done.append(esi)
                    progressed = True
                elif len(reduced) == 1:
                    self._install(reduced[0], bytes(buf))
                    done.append(esi)
                    progressed = True
                else:
                    self.pending[esi] = (reduced, buf)
            for esi in done:
                self.pending.pop(esi, None)

    def complete(self) -> bool:
        return self.have == self.k

    def assemble(self) -> bytes:
        if not self.complete():
            raise ValueError("fountain is incomplete")
        blob = b"".join(self.sources)  # type: ignore[arg-type]
        return blob[: self.file_size]


def marker_centers() -> dict[str, tuple[float, float]]:
    return {
        "tl": (ORIGIN_X - 28, ORIGIN_Y - 28),
        "tr": (ORIGIN_X + COLS * CELL + 28, ORIGIN_Y - 28),
        "br": (ORIGIN_X + COLS * CELL + 28, ORIGIN_Y + ROWS * CELL + 28),
        "bl": (ORIGIN_X - 28, ORIGIN_Y + ROWS * CELL + 28),
    }
