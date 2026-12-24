"""VD04 encoder: rectangular mono grid, optional tiles and 4-color experiment."""
from __future__ import annotations

import hashlib
import os

from PIL import Image, ImageDraw

from protocol import (
    CANVAS_H,
    CANVAS_W,
    CAP,
    CELL,
    COLS,
    ORIGIN_X,
    ORIGIN_Y,
    PROFILE_COLOR4,
    PROFILE_MONO,
    PROFILE_TILES,
    ROWS,
    TILE_COLS,
    TILE_H,
    TILE_ROWS,
    TILE_W,
    bytes_to_bits,
    encode_symbol,
    marker_centers,
    pack_header,
    session_from_digest,
    split_symbols,
)

PALETTE4 = (
    (16, 16, 16),
    (220, 48, 48),
    (40, 180, 72),
    (240, 240, 240),
)


def _draw_markers(draw: ImageDraw.ImageDraw, color_mode: bool) -> None:
    centers = marker_centers()
    ink = (0, 0, 0) if color_mode else 0
    paper = (255, 255, 255) if color_mode else 255

    def square(cx, cy, radius, fill):
        draw.rectangle((cx - radius, cy - radius, cx + radius, cy + radius), fill=fill)

    # TL finder
    tx, ty = centers["tl"]
    square(tx, ty, 22, ink)
    square(tx, ty, 14, paper)
    square(tx, ty, 7, ink)
    # TR solid
    square(*centers["tr"], 18, ink)
    # BR ring
    bx, by = centers["br"]
    square(bx, by, 18, ink)
    square(bx, by, 8, paper)
    # BL solid smaller
    square(*centers["bl"], 16, ink)

    if color_mode:
        patches = [(40, 40), (80, 40), (120, 40), (160, 40)]
        for (x, y), rgb in zip(patches, PALETTE4):
            draw.rectangle((x, y, x + 28, y + 28), fill=rgb)


def render_bits(bits: list[int], colors: int = 2) -> Image.Image:
    color_mode = colors == 4
    image = Image.new("RGB" if color_mode else "L", (CANVAS_W, CANVAS_H), (255, 255, 255) if color_mode else 255)
    if color_mode:
        cells = []
        for i in range(0, COLS * ROWS, 2):
            pair = (bits[i] << 1) | bits[i + 1]
            cells.append(PALETTE4[pair])
        grid = Image.new("RGB", (COLS, ROWS))
        grid.putdata(cells)
        image.paste(grid.resize((COLS * CELL, ROWS * CELL), Image.Resampling.NEAREST), (ORIGIN_X, ORIGIN_Y))
    else:
        grid = Image.new("L", (COLS, ROWS))
        grid.putdata([0 if bit else 255 for bit in bits])
        image.paste(grid.resize((COLS * CELL, ROWS * CELL), Image.Resampling.NEAREST), (ORIGIN_X, ORIGIN_Y))
    _draw_markers(ImageDraw.Draw(image), color_mode)
    return image


def render_packet(packet: bytes, colors: int = 2) -> Image.Image:
    return render_bits(bytes_to_bits(packet), colors=colors)


def build_packets(
    data: bytes,
    name: bytes,
    *,
    overhead: float = 0.25,
    tiles: bool = False,
    colors: int = 2,
) -> tuple[list[bytes], dict]:
    if colors not in (2, 4):
        raise ValueError("colors must be 2 or 4")
    digest = hashlib.sha256(data).digest()
    session = session_from_digest(digest)
    sources = split_symbols(data, CAP)
    k = len(sources)
    extra = max(8, int(round(k * overhead)))
    profile = PROFILE_COLOR4 if colors == 4 else PROFILE_TILES if tiles else PROFILE_MONO
    packets = []
    for esi in range(k + extra):
        payload = encode_symbol(sources, esi, session)
        flags = 1 if esi < k else 0
        header = pack_header(
            profile=profile,
            session=session,
            esi=esi,
            k=k,
            symbol_size=CAP,
            flags=flags,
            file_size=len(data),
            digest=digest,
            name=name,
        )
        packets.append(header + payload)
    meta = {
        "format": "VD04",
        "profile": profile,
        "session": session,
        "k": k,
        "symbols": len(packets),
        "payload_per_frame": CAP,
        "sha256": digest.hex(),
        "tiles": tiles,
        "colors": colors,
        "tile_grid": [TILE_COLS, TILE_ROWS, TILE_W, TILE_H],
    }
    return packets, meta


def frames_for_file(path: str, *, overhead: float = 0.25, tiles: bool = False, colors: int = 2):
    data = open(path, "rb").read()
    name = os.path.basename(path).encode("utf-8")
    packets, meta = build_packets(data, name, overhead=overhead, tiles=tiles, colors=colors)
    frames = [render_packet(packet, colors=colors) for packet in packets]
    return frames, meta, data
