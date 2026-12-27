(function (root) {
  const MAGIC = [0x56, 0x44, 0x30, 0x34];
  const TILE_MAGIC = [0x54, 0x34];
  const HEADER_SIZE = 121, TILE_HEADER_SIZE = 119, TILE_BYTES = 600, TILE_CAP = 481;
  const TILE_COLS = 4, TILE_ROWS = 2, TILE_W = 80, TILE_H = 90;
  const FLAG_RAW = 2, FLAG_INTERLEAVE = 4, FLAG_PAYLOAD_CRC = 8;
  const MODE_GLOBAL = 0xc0;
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
    const out = new Uint8Array(cols * rows);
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
    if ((flags & 240) === MODE_GLOBAL && (k > 128 || view.getUint16(10) >= k + 64 || !(flags & FLAG_PAYLOAD_CRC))) return null;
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

  // GF(256), polynomial 0x11d, compatible with legacy VD03 parity arithmetic.
  const gfExp = new Uint8Array(510), gfLog = new Uint8Array(256), gfRows = new Map();
  { let v = 1; for (let i = 0; i < 255; i++) { gfExp[i] = v; gfLog[v] = i; v <<= 1; if (v & 256) v ^= 0x11d; }
    for (let i = 255; i < 510; i++) gfExp[i] = gfExp[i - 255]; }
  function gfRow(c) {
    if (!gfRows.has(c)) { const row = new Uint8Array(256); for (let i = 1; i < 256; i++) row[i] = c ? gfExp[gfLog[c] + gfLog[i]] : 0; gfRows.set(c, row); }
    return gfRows.get(c);
  }
  function gfInverse(c) { if (!c) throw new Error("GF division by zero"); return gfExp[255 - gfLog[c]]; }
  function gfRepair(esi, k) {
    const groups = Math.ceil(k / 7), offset = esi - k;
    if (offset < 0 || offset >= 2 * groups) return null;
    const group = offset % groups;
    return {group, parity: Math.floor(offset / groups), start: group * 7, end: Math.min(group * 7 + 7, k)};
  }
  function cauchyRepair(esi, k, parityCount = 10, single = false) {
    const groups = single ? 1 : Math.ceil(k / 32), offset = esi - k;
    if (offset < 0 || offset >= parityCount * groups) return null;
    const group = offset % groups, indices = [];
    for (let i = group; i < k; i += groups) indices.push(i);
    return {group, parity: Math.floor(offset / groups), indices};
  }
  function cauchyCoefficient(position, parity, single) { return gfInverse(position ^ ((single ? 128 : 32) + parity)); }

  class FountainDecoder {
    constructor(k, symbolSize, fileSize) {
      this.k = k; this.symbolSize = symbolSize; this.fileSize = fileSize;
      this.sources = new Array(k).fill(null);
      this.pending = new Map();
      this.have = 0;
      this.seen = new Set();
      this.gfPending = new Map();
      this.cauchyPending = new Map();
      this.mode = null;
    }
    add(esi, payload, session, flags = 0) {
      const mode = flags & 240;
      const single = mode === MODE_GLOBAL;
      if (single && (this.k > 128 || esi < 0 || esi >= this.k + 64)) throw new Error("global block exceeds 128+64");
      if ((!single && mode && (mode & (mode - 1))) || (this.mode !== null && this.mode !== mode)) throw new Error("incompatible fountain mode");
      this.mode = mode;
      const repair10 = (mode & 192) ? cauchyRepair(esi, this.k, single ? 64 : (mode & 128) ? 12 : 10, single) : null;
      if (repair10) {
        if (!this.cauchyPending.has(repair10.group)) this.cauchyPending.set(repair10.group, new Map());
        const parities = this.cauchyPending.get(repair10.group);
        if (parities.has(repair10.parity)) return false;
        parities.set(repair10.parity, Uint8Array.from(payload));
        this.recoverCauchy();
        return true;
      }
      const repair = (mode & 32) ? gfRepair(esi, this.k) : null;
      if (repair) {
        if (!this.gfPending.has(repair.group)) this.gfPending.set(repair.group, new Map());
        const parities = this.gfPending.get(repair.group);
        if (parities.has(repair.parity)) return false;
        parities.set(repair.parity, Uint8Array.from(payload));
        this.recoverGf();
        return true;
      }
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
      if (reduced.length === 1) { this.install(reduced[0], data); this.peel(); if (mode & 32) this.recoverGf(); if (mode & 192) this.recoverCauchy(); this.seen.add(esi); return true; }
      if (this.pending.has(esi)) return false;
      this.pending.set(esi, { neighbors: reduced, data });
      this.seen.add(esi);
      return true;
    }
    recoverCauchy() {
      const single = this.mode === MODE_GLOBAL;
      const groups = single ? 1 : Math.ceil(this.k / 32);
      while (true) {
        let changed = false;
        for (const [group, parities] of this.cauchyPending) {
          const indices = [], missing = [];
          for (let i = group; i < this.k; i += groups) { indices.push(i); if (!this.sources[i]) missing.push(i); }
          const count = missing.length;
          if (!count) { this.cauchyPending.delete(group); continue; }
          if (count > parities.size || count > (single ? 64 : this.mode === 128 ? 12 : 10)) continue;
          const positions = new Map(indices.map((index, pos) => [index, pos]));
          const rows = [];
          for (const [parity, packet] of [...parities].sort((a,b)=>a[0]-b[0]).slice(0,count)) {
            const coefficients = Uint8Array.from(missing, i => cauchyCoefficient(positions.get(i), parity, single));
            const data = packet.slice();
            for (const [pos, index] of indices.entries()) {
              const known = this.sources[index]; if (!known) continue;
              const row = gfRow(cauchyCoefficient(pos, parity, single));
              for (let j = 0; j < this.symbolSize; j++) data[j] ^= row[known[j]];
            }
            rows.push({coefficients, data});
          }
          for (let col = 0; col < count; col++) {
            let pivot = col; while (pivot < count && !rows[pivot].coefficients[col]) pivot++;
            if (pivot === count) throw new Error("singular Cauchy recovery matrix");
            [rows[col],rows[pivot]] = [rows[pivot],rows[col]];
            const inv = gfRow(gfInverse(rows[col].coefficients[col]));
            for (let j = 0; j < count; j++) rows[col].coefficients[j] = inv[rows[col].coefficients[j]];
            for (let j = 0; j < this.symbolSize; j++) rows[col].data[j] = inv[rows[col].data[j]];
            for (let r = 0; r < count; r++) {
              if (r === col || !rows[r].coefficients[col]) continue;
              const factor = gfRow(rows[r].coefficients[col]);
              for (let j = 0; j < count; j++) rows[r].coefficients[j] ^= factor[rows[col].coefficients[j]];
              for (let j = 0; j < this.symbolSize; j++) rows[r].data[j] ^= factor[rows[col].data[j]];
            }
          }
          for (let i = 0; i < count; i++) this.install(missing[i], rows[i].data);
          this.cauchyPending.delete(group); changed = true;
        }
        if (!changed) return;
        this.peel();
      }
    }
    recoverGf() {
      while (true) {
        let changed = false;
        for (const [group, parities] of this.gfPending) {
          const start = group * 7, end = Math.min(start + 7, this.k), missing = [];
          for (let i = start; i < end; i++) if (!this.sources[i]) missing.push(i);
          if (!missing.length) { this.gfPending.delete(group); continue; }
          if (missing.length > parities.size || missing.length > 2) continue;
          const residual = new Map([...parities].map(([kind, bytes]) => [kind, bytes.slice()]));
          for (let i = start; i < end; i++) {
            const known = this.sources[i]; if (!known) continue;
            for (const [kind, buf] of residual) {
              const row = gfRow(kind === 0 ? 1 : 1 << (i - start));
              for (let j = 0; j < this.symbolSize; j++) buf[j] ^= row[known[j]];
            }
          }
          if (missing.length === 1) {
            const index = missing[0], kind = residual.keys().next().value;
            const inv = gfRow(gfInverse(kind === 0 ? 1 : 1 << (index - start))), src = residual.get(kind), out = new Uint8Array(this.symbolSize);
            for (let i = 0; i < out.length; i++) out[i] = inv[src[i]];
            this.install(index, out);
          } else {
            if (!residual.has(0) || !residual.has(1)) continue;
            const [first, second] = missing, a = 1 << (first - start), b = 1 << (second - start);
            const inv = gfRow(gfInverse(a ^ b)), weighted = gfRow(b), x = new Uint8Array(this.symbolSize), y = new Uint8Array(this.symbolSize);
            const r0 = residual.get(0), r1 = residual.get(1);
            for (let i = 0; i < x.length; i++) { x[i] = inv[r1[i] ^ weighted[r0[i]]]; y[i] = r0[i] ^ x[i]; }
            this.install(first, x); this.install(second, y);
          }
          this.gfPending.delete(group); changed = true;
        }
        if (!changed) return;
        this.peel();
      }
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

  // PIL draws inclusive marker rectangles: their centres are half a source
  // pixel beyond the integer coordinates. Camera pixel centres are i + .5.
  function monoGrid(rgba, width, height, H, geo) {
    const luma = new Float32Array(geo.rows*geo.cols);
    const bits = new Uint8Array(luma.length);
    let sum=0, n=0;
    for(let row=0;row<geo.rows;row++) {
      const y=geo.originY+(row+.5)*geo.cell-.5;
      const a=H[1]*y+H[2], b=H[4]*y+H[5], c=H[7]*y+1;
      const ax=H[0]+(H[9]||0)*y, bx=H[3]+(H[10]||0)*y;
      for(let col=0;col<geo.cols;col++) {
        const x=geo.originX+(col+.5)*geo.cell-.5;
        const inv=1/(H[6]*x+c);
        const u=(ax*x+a)*inv-.5, v=(bx*x+b)*inv-.5;
        if(u<0 || v<0 || u>=width-1 || v>=height-1) return null;
        const ix=u|0, iy=v|0, dx=u-ix, dy=v-iy;
        const j=(iy*width+ix)*4+1, k=j+width*4;
        const top=rgba[j]+dx*(rgba[j+4]-rgba[j]);
        const bottom=rgba[k]+dx*(rgba[k+4]-rgba[k]);
        sum+=luma[n++]=top+dy*(bottom-top);
      }
    }
    const threshold=sum/n;
    for(let i=0;i<n;i++) bits[i]=luma[i]<threshold ? 1:0;
    return {bits,H,luma,threshold};
  }

  function sampleGrid(rgba, width, height, imageMarkers, colors, geo) {
    geo = geo || DEFAULT;
    const marks = markersOf(geo);
    const canvasMarkers = [marks.tl, marks.tr, marks.br, marks.bl];
    let H = solveHomography(canvasMarkers, imageMarkers);
    // Some resamplers bend straight lines between corners. A bilinear warp
    // handles these views as a fallback after projective decoding failed.
    if (geo.bilinear) {
      const [a,b,c,d] = imageMarkers;
      const w=marks.tr.x-marks.tl.x, h=marks.bl.y-marks.tl.y;
      const x=marks.tl.x, y=marks.tl.y;
      function coefficients(key) {
        const cross=(a[key]-b[key]+c[key]-d[key])/(w*h);
        const ax=(b[key]-a[key])/w-cross*y, ay=(d[key]-a[key])/h-cross*x;
        return [ax,ay,a[key]-ax*x-ay*y-cross*x*y,cross];
      }
      const u=coefficients("x"), v=coefficients("y");
      H=[u[0],u[1],u[2],v[0],v[1],v[2],0,0,1,u[3],v[3]];
    }
    if (!H) return null;
    if(colors!==4) return monoGrid(rgba,width,height,H,geo);
    const bits = [];
    const samples = [];
    const canvasSpan = Math.hypot(canvasMarkers[1].x - canvasMarkers[0].x, canvasMarkers[1].y - canvasMarkers[0].y);
    const imageSpan = Math.hypot(imageMarkers[1].x - imageMarkers[0].x, imageMarkers[1].y - imageMarkers[0].y);
    const cellPx = canvasSpan ? imageSpan / canvasSpan * geo.cell : geo.cell;
    const radius = cellPx >= 6 ? 1 : 0;
    for (let y = 0; y < geo.rows; y++) {
      for (let x = 0; x < geo.cols; x++) {
        const p = applyH(H, geo.originX + (x + 0.5) * geo.cell, geo.originY + (y + 0.5) * geo.cell);
        const rgb = samplePixel(rgba, width, height, p.x, p.y, radius);
        samples.push(rgb);
      }
    }
    const refs = calibrate(rgba, width, height, H);
    for (const sample of samples) {
      const cls = nearestColor(sample, refs);
      bits.push((cls >> 1) & 1, cls & 1);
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
    const attempts = [sampled.bits];
    let last = { corrected: 0, uncorrectable: 0 }, headerProbe = false;
    function looksLikeHeader(bytes) {
      return bytes.length >= 6 && MAGIC.every((v, i) => bytes[i] === v) && bytes[4] === 1 && bytes[5] === geo.profile;
    }
    for (let pass=0; pass<2; pass++) {
      const bits = pass ? deinterleaveBits(sampled.bits, geo.cols, geo.rows) : attempts[0];
      const hamming = decodeHammingBits(bits);
      last = hamming;
      headerProbe = headerProbe || looksLikeHeader(hamming.out);
      let header = parseHeader(hamming.out);
      if (header) return { ok: true, header, corrected: hamming.corrected, uncorrectable: hamming.uncorrectable, tiles: null };
      if (!pass && sampled.luma && looksLikeHeader(hamming.out)) {
        // Undo a little optical blur using the four adjacent cells.
        const {luma, threshold}=sampled, stride=geo.cols;
        const sharpened=bits.slice();
        for(let i=0;i<bits.length;i++) {
          const c=luma[i];
          const avg=((i%stride?luma[i-1]:c)+((i+1)%stride?luma[i+1]:c)+
            (i>=stride?luma[i-stride]:c)+(i+stride<bits.length?luma[i+stride]:c))*.25;
          sharpened[i]=c+.45*(c-avg)<threshold?1:0;
        }
        const fixed=decodeHammingBits(sharpened);
        header=parseHeader(fixed.out);
        if(header) return {ok:true,header,corrected:fixed.corrected,uncorrectable:fixed.uncorrectable,tiles:null};
      }
      const raw = decodeRawBits(bits);
      headerProbe = headerProbe || looksLikeHeader(raw.out);
      header = parseHeader(raw.out);
      if (header) return { ok: true, header, corrected: 0, uncorrectable: 0, tiles: null };
    }
    return { ok: false, corrected: last.corrected, uncorrectable: last.uncorrectable, headerProbe };
  }

  function decodeVd04Frame(rgba, width, height, imageMarkers, colors, hint) {
    let sawHeader = false;
    function shifted(dx, dy) { return imageMarkers.map(p => ({x:p.x + dx, y:p.y + dy})); }
    function attempt(geo, dx, dy) {
      const decoded = tryDecode(rgba, width, height, dx || dy ? shifted(dx, dy) : imageMarkers, geo, geo.colors);
      if (decoded && decoded.ok) decoded.alignment = {profile:geo.profile, dx, dy, bilinear:!!geo.bilinear};
      return decoded;
    }
    if (hint) {
      const geo = GEOMETRIES.find(g => g.profile === hint.profile);
      if (geo) {
        const decoded = attempt(hint.bilinear ? {...geo,bilinear:true} : geo, hint.dx || 0, hint.dy || 0);
        if (decoded && decoded.ok) return decoded;
        sawHeader = sawHeader || !!(decoded && decoded.headerProbe);
        // During a transfer a torn exposure is cheaper to discard than to
        // decode again under every incompatible profile. scan.js unlocks on misses.
        if (hint.locked) return {ok:false, headerProbe:sawHeader};
      }
    }
    const order = [];
    if (colors === 4) order.push(GEOMETRIES[1]);
    order.push(GEOMETRIES[2], DEFAULT);
    for (const geo of GEOMETRIES) if (!order.includes(geo)) order.push(geo);
    for (const geo of order) {
      const decoded = attempt(geo, 0, 0);
      if (decoded && decoded.ok) return decoded;
      sawHeader = sawHeader || !!(decoded && decoded.headerProbe);
      // A recognisable header identifies the profile, but never validates the payload.
      // Retry nearby pixel phases only for that profile; CRC remains mandatory.
      if (decoded && decoded.headerProbe) {
        for (const [dx, dy] of [[-0.5,0], [0.5,0], [0,-0.5], [0,0.5]]) {
          const retried = attempt(geo, dx, dy);
          if (retried && retried.ok) return retried;
        }
      }
    }
    for (const geo of [GEOMETRIES[2], DEFAULT]) {
      const retry = attempt({...geo, bilinear:true}, 0, 0);
      if (retry && retry.ok) return retry;
    }
    const tiles = decodeTiles(rgba, width, height, imageMarkers);
    if (tiles.length) return { ok: true, header: tiles[0], tiles, corrected: 0, uncorrectable: 0 };
    return { ok: false, corrected: 0, uncorrectable: 0, headerProbe: sawHeader };
  }

  root.VTProtocol = {
    COLS, ROWS, CELL, ORIGIN_X, ORIGIN_Y, CANVAS_W, CANVAS_H, HEADER_SIZE, CAP, MARKERS,
    TILE_CAP, TILE_COLS, TILE_ROWS, GEOMETRIES, FLAG_RAW, FLAG_INTERLEAVE,
    crc32, crcParts, fountainNeighbors, decodeHammingBits, parseHeader, parseTile, FountainDecoder,
    sampleGrid, decodeVd04Frame, decodeTiles, HAMMING, CRC_TABLE
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
