// Exercise the actual WebView parser and fountain decoder on Python packets.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const base = path.resolve(__dirname, "..");
const ctx = { console, TextDecoder, Uint8Array, Uint16Array, Uint32Array, Float32Array, DataView, Set, Map, Math };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(base, "app/src/main/assets/protocol.js"), "utf8"), ctx);
const P = ctx.VTProtocol;
const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
for (const name of ["mono", "tile"]) {
  const fixture = spec[name];
  const parse = name === "mono" ? P.parseHeader : P.parseTile;
  const first = parse(Buffer.from(fixture.packets[0], "hex"));
  if (!first || !(first.flags & 8)) throw Error(`${name}: protected packet rejected`);
  if (parse(Buffer.from(fixture.damaged, "hex"))) throw Error(`${name}: corrupted payload accepted`);
  if (parse(Buffer.from(fixture.truncated, "hex"))) throw Error(`${name}: truncated payload accepted`);
  if (!parse(Buffer.from(fixture.legacy, "hex"))) throw Error(`${name}: legacy packet rejected`);
  const decoder = new P.FountainDecoder(first.k, first.symbolSize, first.fileSize);
  // A corrupted first sighting must never reach the fountain. A clean repeat
  // with the same ESI must then be accepted and yield the exact original file.
  const rejected = parse(Buffer.from(fixture.damaged, "hex"));
  if (rejected) decoder.add(rejected.esi, rejected.payload, rejected.session);
  for (const raw of fixture.packets) {
    const p = parse(Buffer.from(raw, "hex"));
    if (!p) throw Error(`${name}: clean packet rejected`);
    decoder.add(p.esi, p.payload, p.session);
  }
  if (!decoder.complete()) throw Error(`${name}: repeat failed to complete`);
  const hash = crypto.createHash("sha256").update(Buffer.from(decoder.assemble())).digest("hex");
  if (hash !== spec.sha256) throw Error(`${name}: final hash mismatch`);
}
console.log(JSON.stringify({ok: true, cases: ["mono", "tile"], protected_corruption_rejected: true, repeat_restored: true, legacy_accepted: true}));
