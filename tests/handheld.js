// Run in a fresh process per checkout; the receiver has no previous state.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const [assets, fixture, spec] = process.argv.slice(2);
const {width, height, states, fps, sha256} = JSON.parse(spec);
require(path.join(assets, "protocol.js"));
require(path.join(assets, "locate.js"));
const fd = fs.openSync(fixture, "r");
const gray = Buffer.alloc(width * height);
const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
const times = [], seek = [], decode = [], unique = new Set();
let misses = 0, previousPoints = null, hint = null, meta = null, decoder = null;
let located = 0, probes = 0, accepted = 0, completed = null, hash = null;
for (let i = 0; i < states; i++) {
  if (i % 8 === 0) continue;
  if (fs.readSync(fd, gray) !== gray.length) throw Error("short fixture");
  for (let j = 0; j < gray.length; j++) rgba[4*j] = rgba[4*j+1] = rgba[4*j+2] = gray[j];
  const t = performance.now();
  const {points} = VTLocate.locateVd04(rgba, width, height, previousPoints);
  const d = performance.now();
  seek.push(d - t);
  previousPoints = points;
  if (points) {
    located++;
    const packet = VTProtocol.decodeVd04Frame(rgba, width, height, points, 2, hint);
    decode.push(performance.now() - d);
    if (packet?.headerProbe && !packet.ok) probes++;
    if (packet?.ok) {
      misses = 0;
      hint = packet.alignment ? {...packet.alignment, width, height, locked:true} : null;
      accepted++;
      for (const h of packet.tiles?.length ? packet.tiles : [packet.header]) {
        if (!meta) {
          meta = h;
          decoder = new VTProtocol.FountainDecoder(h.k, h.symbolSize, h.fileSize);
        }
        if (h.session !== meta.session || h.hash !== meta.hash || h.k !== meta.k ||
            h.symbolSize !== meta.symbolSize || h.fileSize !== meta.fileSize ||
            (h.flags & 240) !== (meta.flags & 240)) throw Error("inconsistent stream");
        unique.add(h.esi);
        if (!completed) decoder.add(h.esi, h.payload, h.session, h.flags);
      }
      if (!completed && decoder.complete()) {
        completed = {state: i+1, streamSeconds: (i+1)/fps, unique: unique.size};
        hash = crypto.createHash("sha256").update(decoder.assemble()).digest("hex");
      }
    } else if (++misses >= 6) {
      hint = null;
      previousPoints = null;
      misses = 0;
    }
  }
  times.push(performance.now() - t);
}
fs.closeSync(fd);
function timing(arr) {
  if (!arr.length) return null;
  const sorted = arr.slice().sort((a, b) => a-b);
  return {p50: +sorted[Math.floor((arr.length-1)*.5)].toFixed(2),
          p95: +sorted[Math.floor((arr.length-1)*.95)].toFixed(2),
          sum: +arr.reduce((a,b) => a+b, 0).toFixed(2)};
}
const ok = hash === sha256 && hash === meta?.hash;
console.log(JSON.stringify({assets, ok, processed: times.length, located, probes, accepted,
  unique: unique.size, recovered: decoder?.have ?? 0, k: meta?.k ?? null, completed,
  hash, ms: {seek: timing(seek), decode: timing(decode), total: timing(times)}}));
if (!ok) process.exitCode = 2;
