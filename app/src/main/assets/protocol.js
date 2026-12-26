(function (root) {
  const MAGIC = [0x56, 0x44, 0x30, 0x34];
  const TILE_MAGIC = [0x54, 0x34];
  const HEADER_SIZE = 121, TILE_HEADER_SIZE = 119, TILE_BYTES = 600, TILE_CAP = 481;
  const TILE_COLS = 4, TILE_ROWS = 2, TILE_W = 80, TILE_H = 90;
  const FLAG_RAW = 2, FLAG_INTERLEAVE = 4, FLAG_PAYLOAD_CRC = 8;
  const PLACES = [3, 5, 6, 7, 9, 10, 11, 12];
  const GEOMETRIES = [
    { profile: 1, cols: 320, rows: 180, cell: 4, canvasW: 1600, canvasH: 900, originX: 160, originY: 90, marker: 28, colors: 2 },
    { profile: 3, cols: 320, rows: 180, cell: 4, canvasW: 1600, canvasH: 900, originX: 160, originY: 90, marker: 28, colors: 4 },
    { profile: 4, cols: 256, rows: 144, cell: 5, canvasW: 1600, canvasH: 900, originX: 160, originY: 90, marker: 28, colors: 2 },
    { profile: 5, cols: 384, rows: 216, cell: 4, canvasW: 1920, canvasH: 1080, originX: 192, originY: 108, marker: 28, colors: 2 },
    { profile: 6, cols: 480, rows: 270, cell: 3, canvasW: 1920, canvasH: 1080, originX: 240, originY: 135, marker: 24, colors: 2 }
  ];
  const DEFAULT = GEOMETRIES[0];
  const COLS = DEFAULT.cols, ROWS = DEFAULT.rows, CELL = DEFAULT.cell;
  const ORIGIN_X = DEFAULT.originX, ORIGIN_Y = DEFAULT.originY;
  const CANVAS_W = DEFAULT.canvasW, CANVAS_H = DEFAULT.canvasH;
  const CAP = COLS * ROWS / 12 - HEADER_SIZE;

  function markersOf(geo) {
    return {
      tl: { x: geo.originX - geo.marker, y: geo.originY - geo.marker },
      tr: { x: geo.originX + geo.cols * geo.cell + geo.marker, y: geo.originY - geo.marker },
      br: { x: geo.originX + geo.cols * geo.cell + geo.marker, y: geo.originY + geo.rows * geo.cell + geo.marker },
      bl: { x: geo.originX - geo.marker, y: geo.originY + geo.rows * geo.cell + geo.marker }
    };
  }
  const MARKERS = markersOf(DEFAULT);

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
  }

  const HAMMING = new Uint16Array(4096);
  for (let word = 0; word < 4096; word++) {
    const bits = new Uint8Array(13);
    for (let j = 0; j < 12; j++) bits[j + 1] = (word >> (11 - j)) & 1;
    let syn = 0;
    for (const p of [1, 2, 4, 8]) {
      let parity = 0;
      for (let j = 1; j <= 12; j++) if (j & p) parity ^= bits[j];
      if (parity) syn |= p;
    }
    let flags = 0;
    if (syn > 12) flags = 2;
    else if (syn) { bits[syn] ^= 1; flags = 1; }
    let value = 0;
    for (const pos of PLACES) value = (value << 1) | bits[pos];
    HAMMING[word] = value | (flags << 8);
  }

  function u32(v) { return v >>> 0; }
  function crc32(bytes, start, end) {
    let c = 0xffffffff;
    for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function crcParts(parts) {
    let c = 0xffffffff;
    for (const part of parts) for (let i = 0; i < part.length; i++) c = CRC_TABLE[(c ^ part[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function rngSeed(session, esi) {
    const state = u32(session ^ u32(Math.imul(esi, 0x9E3779B9)) ^ 0xA5A5A5A5);
    return state || 1;
  }
  function rngNext(state) {
    state = u32(state);
    state ^= u32(state << 13);
    state ^= state >>> 17;
    state ^= u32(state << 5);
    return u32(state) || 1;
  }
  function fountainNeighbors(esi, k, session, flags = 0) {
    if (esi < k) return [esi];
    const stripeCount = Math.ceil(k / 10);
    if ((flags & 16) && esi - k < stripeCount) {
      const result = [];
      for (let i = esi - k; i < k; i += stripeCount) result.push(i);
      return result;
    }
    let state = rngNext(rngSeed(session, esi));
    const pick = state % 100;
    let degree;
    if (pick < 18) degree = 1;
    else if (pick < 55) degree = 2;
    else if (pick < 80) degree = 3;
    else if (pick < 93) degree = 4 + (state % 4);
    else degree = 8 + (state % Math.max(1, Math.min(24, k)));
    degree = Math.max(1, Math.min(k, degree));
    const chosen = [], seen = new Set();
    while (chosen.length < degree) {
      state = rngNext(state);
      const index = state % k;
      if (!seen.has(index)) { seen.add(index); chosen.push(index); }
    }
    chosen.sort((a, b) => a - b);
    return chosen;
  }

  function decodeHammingBits(bits) {
    const out = new Uint8Array(Math.floor(bits.length / 12));
    let corrected = 0, uncorrectable = 0;
    for (let i = 0; i < out.length; i++) {
      let word = 0;
      for (let j = 0; j < 12; j++) word = (word << 1) | bits[i * 12 + j];
      const packed = HAMMING[word];
      const flags = packed >> 8;
      if (flags === 2) uncorrectable++;
      else if (flags === 1) corrected++;
      out[i] = packed & 255;
    }
    return { out, corrected, uncorrectable };
  }
  function decodeRawBits(bits) {
    const out = new Uint8Array(Math.floor(bits.length / 8));
    for (let i = 0; i < out.length; i++) {
      let value = 0;
      for (let j = 0; j < 8; j++) value = (value << 1) | bits[i * 8 + j];
      out[i] = value;
    }
    return { out, corrected: 0, uncorrectable: 0 };
  }
  function deinterleaveBits(bits, cols, rows) {
    const out = new Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      const row = (i / cols) | 0, col = i % cols;
      const dest = ((col * 17 + row * 9) % cols) + ((row * 13 + col * 5) % rows) * cols;
      out[i] = bits[dest];
    }
    return out;
  }

  function knownSymbolSize(profile, symbolSize, flags) {
    const geo = GEOMETRIES.find(g => g.profile === profile) || (profile === 2 ? DEFAULT : null);
    if (!geo && profile !== 2) return false;
    if (profile === 2) return symbolSize === TILE_CAP;
    const cells = geo.cols * geo.rows * (geo.colors === 4 ? 2 : 1);
    const raw = cells / 8 - HEADER_SIZE;
    const ham = cells / 12 - HEADER_SIZE;
    if (flags & FLAG_RAW) return symbolSize === raw;
    return symbolSize === ham || symbolSize === raw;
  }

  function parseHeader(bytes) {
    if (bytes.length < HEADER_SIZE) return null;
    if (bytes[0] !== MAGIC[0] || bytes[1] !== MAGIC[1] || bytes[2] !== MAGIC[2] || bytes[3] !== MAGIC[3]) return null;
    if (bytes[4] !== 1) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const crc = view.getUint32(117);
    const nameLen = bytes[17];
    if (nameLen < 1 || nameLen > 63) return null;
    let name;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(54, 54 + nameLen)); }
    catch (e) { return null; }
    if (!name || /[\\/\x00-\x1f]/.test(name)) return null;
    const fileSize = view.getUint32(18);
    const k = view.getUint16(12);
    const symbolSize = view.getUint16(14);
    const profile = bytes[5], flags = bytes[16];
    if (fileSize < 1 || fileSize > 16777216 || !knownSymbolSize(profile, symbolSize, flags) || k !== Math.ceil(fileSize / symbolSize)) return null;
    if (bytes.length < HEADER_SIZE + symbolSize) return null;
    const check = flags & FLAG_PAYLOAD_CRC ? crcParts([bytes.subarray(0, 117), bytes.subarray(HEADER_SIZE, HEADER_SIZE + symbolSize)]) : crc32(bytes, 0, 117);
    if (check !== crc) return null;
    const hash = Array.from(bytes.subarray(22, 54), x => x.toString(16).padStart(2, "0")).join("");
    return {
      profile, session: view.getUint32(6), esi: view.getUint16(10),
      k, symbolSize, flags, fileSize, name, hash,
      payload: bytes.subarray(HEADER_SIZE, HEADER_SIZE + symbolSize)
    };
  }

  function parseTile(bytes) {
    if (bytes.length < TILE_HEADER_SIZE) return null;
    if (bytes[0] !== TILE_MAGIC[0] || bytes[1] !== TILE_MAGIC[1] || bytes[2] !== 1) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tile = bytes[3], nameLen = bytes[15];
    const fileSize = view.getUint32(16);
    const k = view.getUint16(10);
    const symbolSize = view.getUint16(12);
    if (tile > 7 || nameLen < 1 || nameLen > 63 || symbolSize !== TILE_CAP) return null;
    if (fileSize < 1 || fileSize > 16777216 || k !== Math.ceil(fileSize / symbolSize)) return null;
    if (bytes.length < TILE_HEADER_SIZE + symbolSize) return null;
    const check = bytes[14] & FLAG_PAYLOAD_CRC ? crcParts([bytes.subarray(0, 115), bytes.subarray(TILE_HEADER_SIZE, TILE_HEADER_SIZE + symbolSize)]) : crc32(bytes, 0, 115);
    if (check !== view.getUint32(115)) return null;
    let name;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(52, 52 + nameLen)); }
    catch (e) { return null; }
    if (!name || /[\\/\x00-\x1f]/.test(name)) return null;
    const hash = Array.from(bytes.subarray(20, 52), x => x.toString(16).padStart(2, "0")).join("");
    return {
      profile: 2, tile, session: view.getUint32(4), esi: view.getUint16(8),
      k, symbolSize, flags: bytes[14], fileSize, name, hash,
      payload: bytes.subarray(TILE_HEADER_SIZE, TILE_HEADER_SIZE + symbolSize)
    };
  }

  class FountainDecoder {
    constructor(k, symbolSize, fileSize) {
      this.k = k; this.symbolSize = symbolSize; this.fileSize = fileSize;
      this.sources = new Array(k).fill(null);
      this.pending = new Map();
      this.have = 0;
      this.seen = new Set();
    }
    add(esi, payload, session, flags = 0) {
      if (this.seen.has(esi) && esi < this.k && this.sources[esi]) return false;
      const neighbors = fountainNeighbors(esi, this.k, session, flags);
      const data = new Uint8Array(this.symbolSize);
      data.set(payload.subarray(0, this.symbolSize));
      const reduced = [];
      for (const index of neighbors) {
        const known = this.sources[index];
        if (!known) reduced.push(index);
        else for (let i = 0; i < this.symbolSize; i++) data[i] ^= known[i];
      }
      if (!reduced.length) { this.seen.add(esi); return false; }
      if (reduced.length === 1) { this.install(reduced[0], data); this.peel(); this.seen.add(esi); return true; }
      if (this.pending.has(esi)) return false;
      this.pending.set(esi, { neighbors: reduced, data });
      this.seen.add(esi);
      return true;
    }
    install(index, data) {
      if (!this.sources[index]) { this.sources[index] = data instanceof Uint8Array ? data : new Uint8Array(data); this.have++; }
    }
    peel() {
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (const [esi, item] of this.pending) {
          const reduced = [];
          const buf = item.data;
          for (const index of item.neighbors) {
            const known = this.sources[index];
            if (!known) reduced.push(index);
            else for (let i = 0; i < this.symbolSize; i++) buf[i] ^= known[i];
          }
          if (!reduced.length) { this.pending.delete(esi); progressed = true; }
          else if (reduced.length === 1) { this.install(reduced[0], buf); this.pending.delete(esi); progressed = true; }
          else item.neighbors = reduced;
        }
      }
    }
    complete() { return this.have === this.k; }
    assemble() {
      if (!this.complete()) throw new Error("fountain incomplete");
      const out = new Uint8Array(this.fileSize);
      let at = 0;
      for (let i = 0; i < this.k; i++) {
        const take = Math.min(this.symbolSize, this.fileSize - at);
        out.set(this.sources[i].subarray(0, take), at);
        at += take;
      }
      return out;
    }
  }

  function solveHomography(src, dst) {
    const A = [];
    for (let i = 0; i < 4; i++) {
      const x = src[i].x, y = src[i].y, u = dst[i].x, v = dst[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let col = 0; col < 8; col++) {
      let pivot = col;
      for (let row = col + 1; row < 8; row++) if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
      if (Math.abs(A[pivot][col]) < 1e-10) return null;
      if (pivot !== col) { const tmp = A[col]; A[col] = A[pivot]; A[pivot] = tmp; }
      const div = A[col][col];
      for (let j = col; j < 9; j++) A[col][j] /= div;
      for (let row = 0; row < 8; row++) if (row !== col) {
        const f = A[row][col];
        for (let j = col; j < 9; j++) A[row][j] -= f * A[col][j];
      }
    }
    return [A[0][8], A[1][8], A[2][8], A[3][8], A[4][8], A[5][8], A[6][8], A[7][8], 1];
  }
  function applyH(H, x, y) {
    const z = H[6] * x + H[7] * y + H[8];
    return { x: (H[0] * x + H[1] * y + H[2]) / z, y: (H[3] * x + H[4] * y + H[5]) / z };
  }

  function samplePixel(rgba, width, height, x, y, radius) {
    const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
    let r = 0, g = 0, b = 0, n = 0;
    const rad = radius || 0;
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const xx = ix + dx, yy = iy + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = (yy * width + xx) * 4;
        r += rgba[j]; g += rgba[j + 1]; b += rgba[j + 2]; n++;
      }
    }
    return [r / n, g / n, b / n];
  }

  function sampleGrid(rgba, width, height, imageMarkers, colors, geo) {
    geo = geo || DEFAULT;
    const marks = markersOf(geo);
    const canvasMarkers = [marks.tl, marks.tr, marks.br, marks.bl];
    const H = solveHomography(canvasMarkers, imageMarkers);
    if (!H) return null;
    const bits = [];
    const luminances = new Float32Array(geo.cols * geo.rows);
    const samples = [];
    const canvasSpan = Math.hypot(canvasMarkers[1].x - canvasMarkers[0].x, canvasMarkers[1].y - canvasMarkers[0].y);
    const imageSpan = Math.hypot(imageMarkers[1].x - imageMarkers[0].x, imageMarkers[1].y - imageMarkers[0].y);
    const cellPx = canvasSpan ? imageSpan / canvasSpan * geo.cell : geo.cell;
    const radius = cellPx >= 6 ? 1 : 0;
    for (let y = 0; y < geo.rows; y++) {
      for (let x = 0; x < geo.cols; x++) {
        const p = applyH(H, geo.originX + (x + 0.5) * geo.cell, geo.originY + (y + 0.5) * geo.cell);
        const rgb = samplePixel(rgba, width, height, p.x, p.y, radius);
        if (colors === 4) samples.push(rgb);
        else luminances[y * geo.cols + x] = (rgb[0] + rgb[1] + rgb[2]) / 3;
      }
    }
    if (colors === 4) {
      const refs = calibrate(rgba, width, height, H);
      for (const sample of samples) {
        const cls = nearestColor(sample, refs);
        bits.push((cls >> 1) & 1, cls & 1);
      }
    } else {
      let sum = 0;
      for (let i = 0; i < luminances.length; i++) sum += luminances[i];
      const threshold = sum / luminances.length;
      for (let i = 0; i < luminances.length; i++) bits.push(luminances[i] < threshold ? 1 : 0);
    }
    return { bits, H };
  }

  function calibrate(rgba, width, height, H) {
    const refs = [];
    const patches = [[50, 22], [90, 22], [130, 22], [170, 22]];
    for (const [x, y] of patches) {
      const p = applyH(H, x, y);
      refs.push(samplePixel(rgba, width, height, p.x, p.y, 1));
    }
    return refs;
  }
  function nearestColor(sample, refs) {
    let best = 0, bestD = 1e12;
    for (let i = 0; i < refs.length; i++) {
      const d = (sample[0] - refs[i][0]) ** 2 + (sample[1] - refs[i][1]) ** 2 + (sample[2] - refs[i][2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function bitsToBytes(bits, flags) {
    const work = (flags & FLAG_INTERLEAVE) ? deinterleaveBits(bits, DEFAULT.cols, DEFAULT.rows) : bits;
    if (flags & FLAG_RAW) return decodeRawBits(work);
    return decodeHammingBits(work);
  }

  function decodeTiles(rgba, width, height, imageMarkers) {
    const sampled = sampleGrid(rgba, width, height, imageMarkers, 2, DEFAULT);
    if (!sampled) return [];
    const tiles = [];
    for (let ty = 0; ty < TILE_ROWS; ty++) {
      for (let tx = 0; tx < TILE_COLS; tx++) {
        const bits = [];
        for (let y = 0; y < TILE_H; y++) {
          for (let x = 0; x < TILE_W; x++) bits.push(sampled.bits[(ty * TILE_H + y) * COLS + tx * TILE_W + x]);
        }
        const decoded = decodeHammingBits(bits);
        const tile = parseTile(decoded.out);
        if (tile) tiles.push(tile);
      }
    }
    return tiles;
  }

  function tryDecode(rgba, width, height, imageMarkers, geo, colors) {
    const sampled = sampleGrid(rgba, width, height, imageMarkers, colors, geo);
    if (!sampled) return null;
    const attempts = [sampled.bits, deinterleaveBits(sampled.bits, geo.cols, geo.rows)];
    let last = { corrected: 0, uncorrectable: 0 };
    for (const bits of attempts) {
      const hamming = decodeHammingBits(bits);
      last = hamming;
      let header = parseHeader(hamming.out);
      if (header) return { ok: true, header, corrected: hamming.corrected, uncorrectable: hamming.uncorrectable, tiles: null };
      const raw = decodeRawBits(bits);
      header = parseHeader(raw.out);
      if (header) return { ok: true, header, corrected: 0, uncorrectable: 0, tiles: null };
    }
    return { ok: false, corrected: last.corrected, uncorrectable: last.uncorrectable };
  }

  function decodeVd04Frame(rgba, width, height, imageMarkers, colors) {
    const order = [];
    if (colors === 4) order.push(GEOMETRIES[1]);
    order.push(DEFAULT);
    for (const geo of GEOMETRIES) if (!order.includes(geo)) order.push(geo);
    for (const geo of order) {
      const decoded = tryDecode(rgba, width, height, imageMarkers, geo, geo.colors);
      if (decoded && decoded.ok) return decoded;
    }
    const tiles = decodeTiles(rgba, width, height, imageMarkers);
    if (tiles.length) return { ok: true, header: tiles[0], tiles, corrected: 0, uncorrectable: 0 };
    return { ok: false, corrected: 0, uncorrectable: 0 };
  }

  root.VTProtocol = {
    COLS, ROWS, CELL, ORIGIN_X, ORIGIN_Y, CANVAS_W, CANVAS_H, HEADER_SIZE, CAP, MARKERS,
    TILE_CAP, TILE_COLS, TILE_ROWS, GEOMETRIES, FLAG_RAW, FLAG_INTERLEAVE,
    crc32, crcParts, fountainNeighbors, decodeHammingBits, parseHeader, parseTile, FountainDecoder,
    sampleGrid, decodeVd04Frame, decodeTiles, HAMMING, CRC_TABLE
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
