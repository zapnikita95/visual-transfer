"""Shared VD04 helpers: Hamming, CRC, fountain, geometry, tiles."""
from __future__ import annotations

import struct
import zlib
from functools import lru_cache
from visual_parity import mul as gf_mul

MAGIC = b"VD04"
TILE_MAGIC = b"T4"
VERSION = 1
PROFILE_MONO = 1
PROFILE_TILES = 2
PROFILE_COLOR4 = 3
PROFILE_WIDE = 4
PROFILE_DENSE = 5
PROFILE_FULLHD = 6

FLAG_SYSTEMATIC = 1
FLAG_RAW = 2
FLAG_INTERLEAVE = 4
FLAG_PAYLOAD_CRC = 8
FLAG_STRIPED = 16
FLAG_GF2 = 32
FLAG_GF10 = 64
FLAG_GF12 = 128
MODE_GLOBAL = 0xC0  # Dedicated FEC mode, mutually exclusive with older modes.

COLS = 320
ROWS = 180
CELL = 4
ORIGIN_X = 160
ORIGIN_Y = 90
CANVAS_W = 1600
CANVAS_H = 900
HEADER_SIZE = 121
CAP = COLS * ROWS // 12 - HEADER_SIZE  # 4679
CAP_RAW = COLS * ROWS // 8 - HEADER_SIZE  # 7079
MAX_SIZE = 16 * 1024 * 1024
TILE_COLS = 4
TILE_ROWS = 2
TILE_W = COLS // TILE_COLS
TILE_H = ROWS // TILE_ROWS
TILE_BYTES = TILE_W * TILE_H // 12  # 600
TILE_HEADER_SIZE = 119
TILE_CAP = TILE_BYTES - TILE_HEADER_SIZE  # 481

PLACES = (3, 5, 6, 7, 9, 10, 11, 12)
HEADER = struct.Struct(">4sBBIHHHBBI32s63s")  # crc appended separately
TILE_HEADER = struct.Struct(">2sBBIHHHBBI32s63s")  # crc appended separately

GEOMETRIES = {
    PROFILE_MONO: {"cols": 320, "rows": 180, "cell": 4, "canvas_w": 1600, "canvas_h": 900, "origin_x": 160, "origin_y": 90, "marker": 28},
    PROFILE_TILES: {"cols": 320, "rows": 180, "cell": 4, "canvas_w": 1600, "canvas_h": 900, "origin_x": 160, "origin_y": 90, "marker": 28},
    PROFILE_COLOR4: {"cols": 320, "rows": 180, "cell": 4, "canvas_w": 1600, "canvas_h": 900, "origin_x": 160, "origin_y": 90, "marker": 28},
    PROFILE_WIDE: {"cols": 256, "rows": 144, "cell": 5, "canvas_w": 1600, "canvas_h": 900, "origin_x": 160, "origin_y": 90, "marker": 28},
    PROFILE_DENSE: {"cols": 384, "rows": 216, "cell": 4, "canvas_w": 1920, "canvas_h": 1080, "origin_x": 192, "origin_y": 108, "marker": 28},
    PROFILE_FULLHD: {"cols": 480, "rows": 270, "cell": 3, "canvas_w": 1920, "canvas_h": 1080, "origin_x": 240, "origin_y": 135, "marker": 24},
}


def u32(value: int) -> int:
    return value & 0xFFFFFFFF


def geometry_for(profile: int) -> dict:
    if profile not in GEOMETRIES:
        raise ValueError("unknown vd04 profile")
    return GEOMETRIES[profile]


def capacity_for(profile: int, raw: bool = False) -> int:
    geo = geometry_for(profile)
    cells = geo["cols"] * geo["rows"]
    bits_per_cell = 2 if profile == PROFILE_COLOR4 else 1
    if profile == PROFILE_TILES:
        return TILE_CAP
    if raw:
        return cells * bits_per_cell // 8 - HEADER_SIZE
    return cells * bits_per_cell // 12 - HEADER_SIZE


def encode_hamming_byte(value: int) -> list[int]:
    bits = [0] * 13
    for index, pos in enumerate(PLACES):
        bits[pos] = (value >> (7 - index)) & 1
    for parity in (1, 2, 4, 8):
        bits[parity] = sum(bits[k] for k in range(1, 13) if k & parity) % 2
    return bits[1:]


HAMMING_TABLE = [encode_hamming_byte(i) for i in range(256)]


def bytes_to_raw_bits(payload: bytes) -> list[int]:
    bits: list[int] = []
    for byte in payload:
        for shift in range(7, -1, -1):
            bits.append((byte >> shift) & 1)
    return bits


def interleave_bits(bits: list[int], cols: int, rows: int) -> list[int]:
    grid = [0] * (cols * rows)
    src = bits + [0] * (cols * rows - len(bits))
    for i, bit in enumerate(src[: cols * rows]):
        row, col = divmod(i, cols)
        # Spread consecutive code bits across distant cells.
        dest = ((col * 17 + row * 9) % cols) + ((row * 13 + col * 5) % rows) * cols
        grid[dest] = bit
    return grid


def deinterleave_bits(bits: list[int], cols: int, rows: int) -> list[int]:
    src = bits + [0] * (cols * rows - len(bits))
    out = [0] * (cols * rows)
    for i in range(cols * rows):
        row, col = divmod(i, cols)
        dest = ((col * 17 + row * 9) % cols) + ((row * 13 + col * 5) % rows) * cols
        out[i] = src[dest]
    return out


def bytes_to_bits(
    payload: bytes,
    *,
    cols: int = COLS,
    rows: int = ROWS,
    raw: bool = False,
    interleave: bool = False,
    bits_per_cell: int = 1,
) -> list[int]:
    bits: list[int] = []
    if raw:
        bits = bytes_to_raw_bits(payload)
    else:
        for byte in payload:
            bits.extend(HAMMING_TABLE[byte])
    limit = cols * rows * bits_per_cell
    if len(bits) > limit:
        raise ValueError("payload does not fit the VD04 grid")
    bits.extend([0] * (limit - len(bits)))
    if interleave and bits_per_cell == 1:
        bits = interleave_bits(bits, cols, rows)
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
    payload: bytes = b"",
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
    if flags & FLAG_PAYLOAD_CRC and len(payload) != symbol_size:
        raise ValueError("protected payload must match symbol size")
    checksum_input = body + payload if flags & FLAG_PAYLOAD_CRC else body
    return body + struct.pack(">I", crc32(checksum_input))


def unpack_header(raw: bytes) -> dict:
    if len(raw) < HEADER_SIZE:
        raise ValueError("short header")
    body, crc = raw[: HEADER_SIZE - 4], struct.unpack(">I", raw[HEADER_SIZE - 4 : HEADER_SIZE])[0]
    magic, version, profile, session, esi, k, symbol_size, flags, name_len, file_size, digest, namefield = HEADER.unpack(body)
    payload = raw[HEADER_SIZE:HEADER_SIZE + symbol_size]
    if flags & FLAG_PAYLOAD_CRC and len(payload) != symbol_size:
        raise ValueError("short protected payload")
    if crc32(body + payload if flags & FLAG_PAYLOAD_CRC else body) != crc:
        raise ValueError("packet crc mismatch")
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


def pack_tile(
    *,
    tile: int,
    session: int,
    esi: int,
    k: int,
    symbol_size: int,
    flags: int,
    file_size: int,
    digest: bytes,
    name: bytes,
    payload: bytes,
) -> bytes:
    if not name or len(name) > 63:
        raise ValueError("UTF-8 filename must be 1..63 bytes")
    body = TILE_HEADER.pack(
        TILE_MAGIC,
        VERSION,
        tile,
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
    payload = payload[:symbol_size].ljust(symbol_size, b"\0")
    checksum_input = body + payload if flags & FLAG_PAYLOAD_CRC else body
    packet = body + struct.pack(">I", crc32(checksum_input)) + payload
    if len(packet) > TILE_BYTES:
        raise ValueError("tile packet overflow")
    return packet.ljust(TILE_BYTES, b"\0")


def unpack_tile(raw: bytes) -> dict:
    if len(raw) < TILE_HEADER_SIZE:
        raise ValueError("short tile")
    body, crc = raw[: TILE_HEADER_SIZE - 4], struct.unpack(">I", raw[TILE_HEADER_SIZE - 4 : TILE_HEADER_SIZE])[0]
    magic, version, tile, session, esi, k, symbol_size, flags, name_len, file_size, digest, namefield = TILE_HEADER.unpack(body)
    if magic != TILE_MAGIC or version != VERSION:
        raise ValueError("unsupported tile")
    if tile > 7 or symbol_size != TILE_CAP or file_size < 1 or file_size > MAX_SIZE:
        raise ValueError("bad tile metadata")
    if name_len < 1 or name_len > 63:
        raise ValueError("bad tile name")
    if k != (file_size + symbol_size - 1) // symbol_size:
        raise ValueError("bad tile k")
    payload = raw[TILE_HEADER_SIZE:TILE_HEADER_SIZE + symbol_size]
    if len(payload) != symbol_size:
        raise ValueError("short tile payload")
    if crc32(body + payload if flags & FLAG_PAYLOAD_CRC else body) != crc:
        raise ValueError("tile crc mismatch")
    return {
        "tile": tile,
        "session": session,
        "esi": esi,
        "k": k,
        "symbol_size": symbol_size,
        "flags": flags,
        "file_size": file_size,
        "digest": digest,
        "name": namefield[:name_len],
        "payload": raw[TILE_HEADER_SIZE : TILE_HEADER_SIZE + symbol_size],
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


def fountain_neighbors(esi: int, k: int, session: int, flags: int = 0) -> list[int]:
    if k < 1:
        raise ValueError("k must be positive")
    if esi < k:
        return [esi]
    # Opt-in repair set: cover every source with one of ceil(k/10)
    # independent interleaved stripes before falling back to legacy LT.
    # The mapping depends only on the transmitted k and ESI.
    stripe_count = (k + 9) // 10
    if flags & FLAG_STRIPED and esi - k < stripe_count:
        return list(range(esi - k, k, stripe_count))
    state = rng_seed(session, esi)
    state = rng_next(state)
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


@lru_cache(maxsize=256)
def gf_row(coefficient: int) -> bytes:
    return bytes(gf_mul(coefficient, value) for value in range(256))


@lru_cache(maxsize=255)
def gf_inv(value: int) -> int:
    if not value:
        raise ValueError("zero has no inverse")
    return next(i for i in range(1, 256) if gf_mul(value, i) == 1)


def gf_repair(esi: int, k: int):
    groups = (k + 6) // 7
    offset = esi - k
    if 0 <= offset < 2 * groups:
        group, parity = offset % groups, offset // groups
        return group, parity, list(range(group * 7, min(group * 7 + 7, k)))
    return None


def cauchy_repair(esi: int, k: int, parity_count: int = 10, *, single=False):
    groups = 1 if single else (k + 31) // 32
    offset = esi - k
    if 0 <= offset < parity_count * groups:
        group, parity = offset % groups, offset // groups
        return group, parity, list(range(group, k, groups))
    return None


def cauchy_coefficient(position: int, parity: int, single=False) -> int:
    # Disjoint Cauchy coordinates. Older modes keep the original byte layout.
    return gf_inv(position ^ ((128 if single else 32) + parity))


def repair_for_mode(esi: int, k: int, mode: int):
    if mode == MODE_GLOBAL:
        if not (1 <= k <= 128 and 0 <= esi < k + 64):
            raise ValueError("global block exceeds 128+64")
        return cauchy_repair(esi, k, 64, single=True)
    if mode & (FLAG_GF10 | FLAG_GF12):
        return cauchy_repair(esi, k, 12 if mode & FLAG_GF12 else 10)
    return None


def encode_symbol(sources: list[bytes], esi: int, session: int, flags: int = 0) -> bytes:
    mode = flags & 0xF0
    repair10 = repair_for_mode(esi, len(sources), mode)
    if repair10:
        group, parity, indices = repair10
        result = bytearray(len(sources[0]))
        for pos, index in enumerate(indices):
            row = gf_row(cauchy_coefficient(pos, parity, mode == MODE_GLOBAL))
            for i, value in enumerate(sources[index]):
                result[i] ^= row[value]
        return bytes(result)
    repair = gf_repair(esi, len(sources)) if flags & FLAG_GF2 else None
    if repair:
        group, parity, indices = repair
        result = bytearray(len(sources[0]))
        for pos, index in enumerate(indices):
            row = gf_row(1 if parity == 0 else 1 << pos)
            for i, value in enumerate(sources[index]):
                result[i] ^= row[value]
        return bytes(result)
    neighbors = fountain_neighbors(esi, len(sources), session, flags)
    return xor_bytes([sources[i] for i in neighbors])


class FountainDecoder:
    def __init__(self, k: int, symbol_size: int, file_size: int):
        self.k = k
        self.symbol_size = symbol_size
        self.file_size = file_size
        self.sources: list[bytes | None] = [None] * k
        self.pending: dict[int, tuple[list[int], bytearray]] = {}
        self.have = 0
        self.gf_pending: dict[int, dict[int, bytes]] = {}
        self.cauchy_pending: dict[int, dict[int, bytes]] = {}
        self.mode = None

    def add(self, esi: int, payload: bytes, session: int, flags: int = 0) -> bool:
        mode = flags & (FLAG_STRIPED | FLAG_GF2 | FLAG_GF10 | FLAG_GF12)
        if (mode != MODE_GLOBAL and mode and mode & (mode - 1)) or (self.mode is not None and self.mode != mode):
            raise ValueError("incompatible fountain mode")
        self.mode = mode
        if len(payload) != self.symbol_size:
            payload = payload[: self.symbol_size].ljust(self.symbol_size, b"\0")
        repair10 = repair_for_mode(esi, self.k, mode)
        if repair10:
            group, parity, _ = repair10
            rows = self.cauchy_pending.setdefault(group, {})
            if parity in rows:
                return False
            rows[parity] = bytes(payload)
            self._recover_cauchy()
            return True
        repair = gf_repair(esi, self.k) if mode & FLAG_GF2 else None
        if repair:
            group, parity, _ = repair
            rows = self.gf_pending.setdefault(group, {})
            if parity in rows:
                return False
            rows[parity] = bytes(payload)
            self._recover_gf()
            return True
        neighbors = fountain_neighbors(esi, self.k, session, flags)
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
            if mode & FLAG_GF2:
                self._recover_gf()
            if mode & (FLAG_GF10 | FLAG_GF12):
                self._recover_cauchy()
            return True
        key = esi
        if key in self.pending:
            return False
        self.pending[key] = (reduced, data)
        return True

    def _recover_cauchy(self) -> None:
        single = self.mode == MODE_GLOBAL
        groups = 1 if single else (self.k + 31) // 32
        while True:
            changed = False
            for group, parities in list(self.cauchy_pending.items()):
                indices = list(range(group, self.k, groups))
                missing = [i for i in indices if self.sources[i] is None]
                count = len(missing)
                if not count:
                    del self.cauchy_pending[group]
                    continue
                if count > len(parities) or count > (64 if single else 12 if self.mode == FLAG_GF12 else 10):
                    continue
                positions = {index: pos for pos, index in enumerate(indices)}
                rows = []
                for parity, packet in sorted(parities.items())[:count]:
                    coefficients = [cauchy_coefficient(positions[i], parity, single) for i in missing]
                    data = bytearray(packet)
                    for pos, index in enumerate(indices):
                        known = self.sources[index]
                        if known is None:
                            continue
                        table = gf_row(cauchy_coefficient(pos, parity, single))
                        for i, value in enumerate(known):
                            data[i] ^= table[value]
                    rows.append([coefficients, data])
                for col in range(count):
                    pivot = next((r for r in range(col, count) if rows[r][0][col]), None)
                    if pivot is None:
                        raise ValueError("singular Cauchy recovery matrix")
                    rows[col], rows[pivot] = rows[pivot], rows[col]
                    coef, data = rows[col]
                    table = gf_row(gf_inv(coef[col]))
                    rows[col][0] = [table[v] for v in coef]
                    rows[col][1] = bytearray(table[v] for v in data)
                    for r in range(count):
                        if r == col or not rows[r][0][col]:
                            continue
                        factor = gf_row(rows[r][0][col])
                        rows[r][0] = [a ^ factor[b] for a, b in zip(rows[r][0], rows[col][0])]
                        rows[r][1] = bytearray(a ^ factor[b] for a, b in zip(rows[r][1], rows[col][1]))
                for index, (_, data) in zip(missing, rows):
                    self._install(index, bytes(data))
                del self.cauchy_pending[group]
                changed = True
            if not changed:
                return
            self._peel()

    def _recover_gf(self) -> None:
        while True:
            changed = False
            for group, parities in list(self.gf_pending.items()):
                indices = list(range(group * 7, min(group * 7 + 7, self.k)))
                missing = [i for i in indices if self.sources[i] is None]
                if not missing:
                    del self.gf_pending[group]
                    continue
                if len(missing) > len(parities) or len(missing) > 2:
                    continue
                residual = {kind: bytearray(value) for kind, value in parities.items()}
                for pos, index in enumerate(indices):
                    known = self.sources[index]
                    if known is None:
                        continue
                    for kind, buf in residual.items():
                        row = gf_row(1 if kind == 0 else 1 << pos)
                        for offset, value in enumerate(known):
                            buf[offset] ^= row[value]
                if len(missing) == 1:
                    index = missing[0]
                    kind = next(iter(residual))
                    coef = 1 if kind == 0 else 1 << (index - group * 7)
                    inv = gf_row(gf_inv(coef))
                    self._install(index, bytes(inv[value] for value in residual[kind]))
                else:
                    if 0 not in residual or 1 not in residual:
                        continue
                    first, second = missing
                    a = 1 << (first - group * 7)
                    b = 1 << (second - group * 7)
                    inv, weighted = gf_row(gf_inv(a ^ b)), gf_row(b)
                    first_bytes = bytes(inv[v ^ weighted[u]] for u, v in zip(residual[0], residual[1]))
                    second_bytes = bytes(u ^ v for u, v in zip(residual[0], first_bytes))
                    self._install(first, first_bytes)
                    self._install(second, second_bytes)
                del self.gf_pending[group]
                changed = True
            if not changed:
                return
            self._peel()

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


def marker_centers(profile: int = PROFILE_MONO) -> dict[str, tuple[float, float]]:
    geo = geometry_for(profile)
    ox, oy, cell, cols, rows, marker = (
        geo["origin_x"],
        geo["origin_y"],
        geo["cell"],
        geo["cols"],
        geo["rows"],
        geo["marker"],
    )
    return {
        "tl": (ox - marker, oy - marker),
        "tr": (ox + cols * cell + marker, oy - marker),
        "br": (ox + cols * cell + marker, oy + rows * cell + marker),
        "bl": (ox - marker, oy + rows * cell + marker),
    }
