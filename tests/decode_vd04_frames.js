const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const base = path.resolve(__dirname, "..");
const ctx = { console, TextDecoder, Uint8Array, Uint16Array, Uint32Array, Float32Array, DataView, Set, Map, Math, performance };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(base, "app/src/main/assets/protocol.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(base, "app/src/main/assets/locate.js"), "utf8"), ctx);
const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const drop = new Set(spec.drop || []);
let decoder = null, meta = null, accepted = 0;
function accept(header) {
  if (!meta) {
    meta = header;
    decoder = new ctx.VTProtocol.FountainDecoder(header.k, header.symbolSize, header.fileSize);
  } else if (meta.session !== header.session || meta.hash !== header.hash) {
    return;
  }
  decoder.add(header.esi, header.payload, header.session, header.flags);
  accepted++;
}
for (let i = spec.start_at || 0; i < spec.frames.length; i++) {
  if (drop.has(i)) continue;
  const rgba = new Uint8Array(fs.readFileSync(spec.frames[i]));
  const found = ctx.VTLocate.locateVd04(rgba, spec.width, spec.height);
  if (!found.points) {
    if (spec.allow_locate_fail) continue;
    console.error("locate failed", i, found.candidates && found.candidates.length);
    process.exit(1);
  }
  const decoded = ctx.VTProtocol.decodeVd04Frame(rgba, spec.width, spec.height, found.points, spec.colors || 2);
  if (!decoded || !decoded.ok) {
    if (spec.allow_decode_fail) continue;
    console.error("decode failed", i, decoded);
    process.exit(1);
  }
  if (decoded.tiles && decoded.tiles.length) decoded.tiles.forEach(accept);
  else accept(decoded.header);
  if (decoder && decoder.complete()) break;
}
if (!decoder || !decoder.complete()) {
  console.error("incomplete", decoder && decoder.have, meta && meta.k, accepted);
  process.exit(1);
}
const out = Buffer.from(decoder.assemble());
const sha = crypto.createHash("sha256").update(out).digest("hex");
if (sha !== spec.sha256) {
  console.error("sha mismatch", sha, spec.sha256);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, accepted, sha256: sha }));
