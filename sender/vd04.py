"""VD04 encoder: rectangular grids, tiles, optional 4-color experiment."""
from __future__ import annotations

import hashlib
import os
import random

from PIL import Image, ImageDraw

from protocol import (
    CAP,
    FLAG_INTERLEAVE,
    FLAG_PAYLOAD_CRC,
    FLAG_STRIPED,
    FLAG_GF2,
    FLAG_GF10,
    FLAG_GF12,
    MODE_GLOBAL,
    FLAG_RAW,
    FLAG_SYSTEMATIC,
    PROFILE_COLOR4,
    PROFILE_DENSE,
    PROFILE_FULLHD,
    PROFILE_MONO,
    PROFILE_TILES,
    PROFILE_WIDE,
    TILE_CAP,
    TILE_COLS,
    TILE_H,
    TILE_ROWS,
    TILE_W,
    bytes_to_bits,
    capacity_for,
    encode_symbol,
    geometry_for,
    marker_centers,
    pack_header,
    pack_tile,
    session_from_digest,
    split_symbols,
)

PALETTE4 = (
    (16, 16, 16),
    (220, 48, 48),
    (40, 180, 72),
    (240, 240, 240),
)

GRID_PROFILES = {
    "320x180": PROFILE_MONO,
    "256x144": PROFILE_WIDE,
    "384x216": PROFILE_DENSE,
    "480x270": PROFILE_FULLHD,
}


def _draw_markers(draw: ImageDraw.ImageDraw, color_mode: bool, profile: int) -> None:
    centers = marker_centers(profile)
    geo = geometry_for(profile)
    ink = (0, 0, 0) if color_mode else 0
    paper = (255, 255, 255) if color_mode else 255
    scale = max(1, geo["marker"] / 28)

    def square(cx, cy, radius, fill):
        r = radius * scale
        draw.rectangle((cx - r, cy - r, cx + r, cy + r), fill=fill)

    tx, ty = centers["tl"]
    square(tx, ty, 22, ink)
    square(tx, ty, 14, paper)
    square(tx, ty, 7, ink)
    square(*centers["tr"], 18, ink)
    bx, by = centers["br"]
    square(bx, by, 18, ink)
    square(bx, by, 8, paper)
    square(*centers["bl"], 16, ink)

    if color_mode:
        patches = [(36, 8), (76, 8), (116, 8), (156, 8)]
        for (x, y), rgb in zip(patches, PALETTE4):
            draw.rectangle((x, y, x + 28, y + 28), fill=rgb)


def render_bits(bits: list[int], colors: int = 2, profile: int = PROFILE_MONO) -> Image.Image:
    geo = geometry_for(profile)
    cols, rows, cell = geo["cols"], geo["rows"], geo["cell"]
    color_mode = colors == 4
    canvas = (geo["canvas_w"], geo["canvas_h"])
    image = Image.new("RGB" if color_mode else "L", canvas, (255, 255, 255) if color_mode else 255)
    if color_mode:
        cells = []
        for i in range(0, cols * rows * 2, 2):
            pair = (bits[i] << 1) | bits[i + 1]
            cells.append(PALETTE4[pair])
        grid = Image.new("RGB", (cols, rows))
        grid.putdata(cells)
        image.paste(grid.resize((cols * cell, rows * cell), Image.Resampling.NEAREST), (geo["origin_x"], geo["origin_y"]))
    else:
        grid = Image.new("L", (cols, rows))
        grid.putdata([0 if bit else 255 for bit in bits])
        image.paste(grid.resize((cols * cell, rows * cell), Image.Resampling.NEAREST), (geo["origin_x"], geo["origin_y"]))
    _draw_markers(ImageDraw.Draw(image), color_mode, profile)
    return image


def render_packet(packet: bytes, colors: int = 2, profile: int = PROFILE_MONO, raw: bool = False, interleave: bool = False) -> Image.Image:
    geo = geometry_for(profile)
    bits = bytes_to_bits(
        packet,
        cols=geo["cols"],
        rows=geo["rows"],
        raw=raw,
        interleave=interleave,
        bits_per_cell=2 if colors == 4 else 1,
    )
    return render_bits(bits, colors=colors, profile=profile)


def render_tiles(tile_packets: list[bytes]) -> Image.Image:
    geo = geometry_for(PROFILE_TILES)
    bits = [0] * (geo["cols"] * geo["rows"])
    for index, packet in enumerate(tile_packets):
        tile_bits = bytes_to_bits(packet, cols=TILE_W, rows=TILE_H)
        tx, ty = index % TILE_COLS, index // TILE_COLS
        for y in range(TILE_H):
            for x in range(TILE_W):
                bits[(ty * TILE_H + y) * geo["cols"] + tx * TILE_W + x] = tile_bits[y * TILE_W + x]
    return render_bits(bits, colors=2, profile=PROFILE_TILES)


def _profile_id(colors: int, tiles: bool, grid: str) -> int:
    if colors == 4:
        return PROFILE_COLOR4
    if tiles:
        return PROFILE_TILES
    return GRID_PROFILES[grid]


def build_packets(
    data: bytes,
    name: bytes,
    *,
    overhead: float = 0.10,
    tiles: bool = False,
    colors: int = 2,
    inner: str = "hamming",
    interleave: bool = False,
    grid: str = "320x180",
    striped: bool = False,
    gf2: bool = False,
    gf10: bool = False,
    gf12: bool = False,
    gf_global: bool = False,
) -> tuple[list, dict]:
    if sum((striped, gf2, gf10, gf12, gf_global)) > 1:
        raise ValueError("striped, gf2, gf10, gf12 and gf_global are mutually exclusive")
    if colors not in (2, 4):
        raise ValueError("colors must be 2 or 4")
    if inner not in ("hamming", "none"):
        raise ValueError("inner must be hamming or none")
    if grid not in GRID_PROFILES:
        raise ValueError("unknown grid")
    if tiles and (colors == 4 or grid != "320x180"):
        raise ValueError("tiles currently use the 320x180 mono grid")
    digest = hashlib.sha256(data).digest()
    session = session_from_digest(digest)
    profile = _profile_id(colors, tiles, grid)
    raw = inner == "none"
    symbol_size = TILE_CAP if tiles else capacity_for(profile, raw=raw)
    sources = split_symbols(data, symbol_size)
    k = len(sources)
    extra = max(8, int(round(k * overhead)))
    if gf_global and (tiles or not 1 <= k <= 128 or extra > 64):
        raise ValueError("global mode requires untiled frames, 1..128 source and up to 64 repair symbols")
    flags_base = (MODE_GLOBAL if gf_global else 0) | FLAG_PAYLOAD_CRC | (FLAG_RAW if raw else 0) | (FLAG_INTERLEAVE if interleave else 0) | (FLAG_STRIPED if striped else 0) | (FLAG_GF2 if gf2 else 0) | (FLAG_GF10 if gf10 else 0) | (FLAG_GF12 if gf12 else 0)
    packets: list = []
    if tiles:
        esi = 0
        total = k + extra
        while esi < total:
            state = []
            for tile in range(TILE_COLS * TILE_ROWS):
                payload = encode_symbol(sources, esi, session, flags_base)
                flags = flags_base | (FLAG_SYSTEMATIC if esi < k else 0)
                state.append(
                    pack_tile(
                        tile=tile,
                        session=session,
                        esi=esi,
                        k=k,
                        symbol_size=symbol_size,
                        flags=flags,
                        file_size=len(data),
                        digest=digest,
                        name=name,
                        payload=payload,
                    )
                )
                esi += 1
            packets.append(state)
        manifest = None
        meta_name = name
    else:
        manifest = None
        meta_name = name
        for esi in range(k + extra):
            payload = encode_symbol(sources, esi, session, flags_base)
            flags = flags_base | (FLAG_SYSTEMATIC if esi < k else 0)
            header = pack_header(
                profile=profile,
                session=session,
                esi=esi,
                k=k,
                symbol_size=symbol_size,
                flags=flags,
                file_size=len(data),
                digest=digest,
                name=name,
                payload=payload,
            )
            packets.append(header + payload)
    meta = {
        "format": "VD04",
        "profile": profile,
        "session": session,
        "k": k,
        "symbols": (k + extra) if not tiles else (k + extra),
        "states": len(packets),
        "payload_per_frame": symbol_size if not tiles else symbol_size * TILE_COLS * TILE_ROWS,
        "symbol_size": symbol_size,
        "sha256": digest.hex(),
        "tiles": tiles,
        "colors": colors,
        "inner": inner,
        "interleave": interleave,
        "striped": striped,
        "gf2": gf2,
        "gf10": gf10,
        "gf10_repair_symbols": min(extra, 10 * ((k + 31) // 32)) if gf10 else 0,
        "gf10_full_repair_symbols": 10 * ((k + 31) // 32) if gf10 else 0,
        "gf_global": gf_global,
        "gf12": gf12,
        "gf12_repair_symbols": min(extra, 12 * ((k + 31) // 32)) if gf12 else 0,
        "gf12_full_repair_symbols": 12 * ((k + 31) // 32) if gf12 else 0,
        "grid": grid,
        "tile_grid": [TILE_COLS, TILE_ROWS, TILE_W, TILE_H],
        "name": meta_name.decode("utf-8"),
        "manifest": manifest.hex() if manifest else None,
    }
    return packets, meta


def transmission_order(packets: list, session: int, spread: bool = False) -> list:
    """Distribute systematic and repair states over time without changing their IDs."""
    if not spread:
        return packets
    ordered = list(packets)
    random.Random(session).shuffle(ordered)
    return ordered


def iter_render_transfer(packets: list, meta: dict):
    """Render one state at a time so long transfers do not retain every image."""
    if meta["tiles"]:
        for state in packets:
            yield render_tiles(state)
        return
    profile = meta["profile"]
    colors = meta["colors"]
    raw = meta["inner"] == "none"
    interleave = meta["interleave"]
    for packet in packets:
        yield render_packet(packet, colors=colors, profile=profile, raw=raw, interleave=interleave)


def render_transfer(packets: list, meta: dict) -> list[Image.Image]:
    return list(iter_render_transfer(packets, meta))


def frames_for_file(
    path: str,
    *,
    overhead: float = 0.10,
    tiles: bool = False,
    colors: int = 2,
    inner: str = "hamming",
    interleave: bool = False,
    grid: str = "320x180",
    striped: bool = False,
    gf2: bool = False,
    gf10: bool = False,
    gf12: bool = False,
    gf_global: bool = False,
):
    data = open(path, "rb").read()
    name = os.path.basename(path).encode("utf-8")
    packets, meta = build_packets(
        data, name, overhead=overhead, tiles=tiles, colors=colors, inner=inner, interleave=interleave, grid=grid, striped=striped, gf2=gf2, gf10=gf10, gf12=gf12, gf_global=gf_global
    )
    return render_transfer(packets, meta), meta, data
