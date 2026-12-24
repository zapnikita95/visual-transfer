(function (root) {
  const MAGIC = [0x56, 0x44, 0x30, 0x34];
  const COLS = 320, ROWS = 180, CELL = 4, ORIGIN_X = 160, ORIGIN_Y = 90;
  const CANVAS_W = 1600, CANVAS_H = 900, HEADER_SIZE = 121, CAP = 4679;
  const PLACES = [3, 5, 6, 7, 9, 10, 11, 12];
  const MARKERS = {
    tl: { x: ORIGIN_X - 28, y: ORIGIN_Y - 28 },
    tr: { x: ORIGIN_X + COLS * CELL + 28, y: ORIGIN_Y - 28 },
    br: { x: ORIGIN_X + COLS * CELL + 28, y: ORIGIN_Y + ROWS * CELL + 28 },
    bl: { x: ORIGIN_X - 28, y: ORIGIN_Y + ROWS * CELL + 28 }
  };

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
  function fountainNeighbors(esi, k, session) {
    if (esi < k) return [esi];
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

  function parseHeader(bytes) {
    if (bytes.length < HEADER_SIZE) return null;
    if (bytes[0] !== MAGIC[0] || bytes[1] !== MAGIC[1] || bytes[2] !== MAGIC[2] || bytes[3] !== MAGIC[3]) return null;
    if (bytes[4] !== 1) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const crc = view.getUint32(117);
    if (crc32(bytes, 0, 117) !== crc) return null;
    const nameLen = bytes[17];
    if (nameLen < 1 || nameLen > 63) return null;
    let name;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(54, 54 + nameLen)); }
    catch (e) { return null; }
    if (!name || /[\\/\x00-\x1f]/.test(name)) return null;
    const fileSize = view.getUint32(18);
    const k = view.getUint16(12);
    const symbolSize = view.getUint16(14);
    if (fileSize < 1 || fileSize > 16777216 || symbolSize !== CAP || k !== Math.ceil(fileSize / CAP)) return null;
    const hash = Array.from(bytes.subarray(22, 54), x => x.toString(16).padStart(2, "0")).join("");
    return {
      profile: bytes[5],
      session: view.getUint32(6),
      esi: view.getUint16(10),
      k, symbolSize, flags: bytes[16], fileSize, name, hash,
      payload: bytes.subarray(HEADER_SIZE, HEADER_SIZE + symbolSize)
    };
  }

  class FountainDecoder {
    constructor(k, symbolSize, fileSize) {
      this.k = k; this.symbolSize = symbolSize; this.fileSize = fileSize;
      this.sources = new Array(k).fill(null);
      this.pending = new Map();
      this.have = 0;
    }
    add(esi, payload, session) {
      const neighbors = fountainNeighbors(esi, this.k, session);
      const data = new Uint8Array(this.symbolSize);
      data.set(payload.subarray(0, this.symbolSize));
      const reduced = [];
      for (const index of neighbors) {
        const known = this.sources[index];
        if (!known) reduced.push(index);
        else for (let i = 0; i < this.symbolSize; i++) data[i] ^= known[i];
      }
      if (!reduced.length) return false;
      if (reduced.length === 1) { this.install(reduced[0], data); this.peel(); return true; }
      if (this.pending.has(esi)) return false;
      this.pending.set(esi, { neighbors: reduced, data });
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

  function sampleGrid(rgba, width, height, imageMarkers, colors) {
    const canvasMarkers = [MARKERS.tl, MARKERS.tr, MARKERS.br, MARKERS.bl];
    const H = solveHomography(canvasMarkers, imageMarkers);
    if (!H) return null;
    const bits = [];
    const luminances = new Float32Array(COLS * ROWS);
    const samples = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const p = applyH(H, ORIGIN_X + (x + 0.5) * CELL, ORIGIN_Y + (y + 0.5) * CELL);
        const ix = Math.max(0, Math.min(width - 1, Math.round(p.x)));
        const iy = Math.max(0, Math.min(height - 1, Math.round(p.y)));
        const j = (iy * width + ix) * 4;
        const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
        if (colors === 4) samples.push([r, g, b]);
        else luminances[y * COLS + x] = (r + g + b) / 3;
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
    return bits;
  }

  function calibrate(rgba, width, height, H) {
    const refs = [];
    const patches = [[54, 54], [94, 54], [134, 54], [174, 54]];
    for (const [x, y] of patches) {
      const p = applyH(H, x, y);
      const ix = Math.max(0, Math.min(width - 1, Math.round(p.x)));
      const iy = Math.max(0, Math.min(height - 1, Math.round(p.y)));
      const j = (iy * width + ix) * 4;
      refs.push([rgba[j], rgba[j + 1], rgba[j + 2]]);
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

  function decodeVd04Frame(rgba, width, height, imageMarkers, colors) {
    const bits = sampleGrid(rgba, width, height, imageMarkers, colors || 2);
    if (!bits) return null;
    const decoded = decodeHammingBits(bits);
    const header = parseHeader(decoded.out);
    if (!header) return { ok: false, corrected: decoded.corrected, uncorrectable: decoded.uncorrectable };
    return { ok: true, header, corrected: decoded.corrected, uncorrectable: decoded.uncorrectable };
  }

  root.VTProtocol = {
    COLS, ROWS, CELL, ORIGIN_X, ORIGIN_Y, CANVAS_W, CANVAS_H, HEADER_SIZE, CAP, MARKERS,
    crc32, crcParts, fountainNeighbors, decodeHammingBits, parseHeader, FountainDecoder,
    sampleGrid, decodeVd04Frame, HAMMING, CRC_TABLE
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
