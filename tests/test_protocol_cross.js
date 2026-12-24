const fs = require("fs");
const path = require("path");
const vm = require("vm");
const base = path.resolve(__dirname, "..");
const ctx = { console, TextDecoder, Uint8Array, Uint16Array, Uint32Array, Float32Array, DataView, Set, Map, Math };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(base, "app/src/main/assets/protocol.js"), "utf8"), ctx);
const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const P = ctx.VTProtocol;
const neighbors = spec.cases.map(c => P.fountainNeighbors(c.esi, c.k, c.session));
for (let i = 0; i < spec.cases.length; i++) {
  const a = neighbors[i].join(",");
  const b = spec.cases[i].neighbors.join(",");
  if (a !== b) {
    console.error("neighbor mismatch", spec.cases[i], a, b);
    process.exit(1);
  }
}
const header = Buffer.from(spec.header_hex, "hex");
const parsed = P.parseHeader(header);
if (!parsed || parsed.name !== spec.name || parsed.k !== spec.k || parsed.fileSize !== spec.file_size) {
  console.error("header parse failed", parsed);
  process.exit(1);
}
const decoder = new P.FountainDecoder(spec.k, spec.symbol_size, spec.file_size);
for (const item of spec.symbols) decoder.add(item.esi, Buffer.from(item.hex, "hex"), spec.session);
if (!decoder.complete()) {
  console.error("fountain incomplete", decoder.have, spec.k);
  process.exit(1);
}
const out = Buffer.from(decoder.assemble());
if (out.toString("hex") !== spec.file_hex) {
  console.error("assembled bytes mismatch");
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, k: spec.k, symbols: spec.symbols.length }));
