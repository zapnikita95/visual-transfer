const fs = require("fs"), path = require("path"), vm = require("vm"), crypto = require("crypto");
const root = path.resolve(__dirname, "..");
const fixtures = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const elements = {};
function element(id) {
  if (!elements[id]) elements[id] = {textContent:"", style:{}, append(){}, getContext(){return {};}, files:[]};
  return elements[id];
}
const document = {querySelector: element, createElement: () => element("canvas")};
const ctx = {document, console, TextDecoder, Uint8Array, Uint16Array, Uint32Array, Float32Array,
  DataView, Set, Map, Math, performance, Date, URL, Blob, Promise,
  atob: s => Buffer.from(s, "base64").toString("binary"),
  VTLegacy: {clearSession(){}}, AndroidBridge: {startNative(){}, stopNative(){}},
  crypto: crypto.webcrypto};
ctx.globalThis = ctx; ctx.window = ctx;
vm.createContext(ctx);
for (const name of ["protocol.js", "scan.js"])
  vm.runInContext(fs.readFileSync(path.join(root, "app/src/main/assets", name), "utf8"), ctx);
const P = ctx.VTProtocol;
for (const scheme of ["legacy", "striped"]) {
  let decoder, accepted = 0;
  for (const [i, raw] of fixtures[scheme].entries()) {
    if (i % 8 === 0) continue;
    const p = P.parseHeader(Buffer.from(raw, "hex"));
    if (!p || Boolean(p.flags & 16) !== (scheme === "striped")) throw Error("bad packet flags");
    if (!decoder) decoder = new P.FountainDecoder(p.k, p.symbolSize, p.fileSize);
    decoder.add(p.esi, p.payload, p.session, p.flags); accepted++;
  }
  if (decoder.complete() !== (scheme === "striped")) throw Error(`${scheme}: incorrect recovery`);
  if (decoder.complete() && crypto.createHash("sha256").update(Buffer.from(decoder.assemble())).digest("hex") !== fixtures.sha256)
    throw Error("striped bytes mismatch");
}
// Simulate the native JSON bridge with actual parsed packets. A different FEC
// scheme of the same file/session must not pollute the current decoder.
function nativePacket(raw) {
  const p = P.parseHeader(Buffer.from(raw, "hex"));
  return {...p, payload: Buffer.from(p.payload).toString("base64")};
}
const legacy = fixtures.legacy.map(nativePacket), striped = fixtures.striped.map(nativePacket);
ctx.VTNative.onPacket(legacy[1]);
if (!element("#status").textContent.includes("Собрано 1 из")) throw Error("first native packet not accepted");
ctx.VTNative.onPacket(striped[2]);
if (!element("#status").textContent.includes("Собрано 1 из")) throw Error("mixed striped session accepted");
ctx.VTNative.onPacket(legacy[2]);
if (!element("#status").textContent.includes("Собрано 2 из")) throw Error("legacy native continuation failed");
if (!fs.readFileSync(path.join(root,"app/src/main/java/ru/visualscan/NativeCamera.java"),"utf8").includes('json.put("flags", packet.flags)'))
  throw Error("native JSON bridge does not provide flags");
console.log(JSON.stringify({ok:true, packet_crc:true, first_pass_striped:true, sha256:fixtures.sha256, legacy_compatible:true, mixed_session_rejected:true, native_bridge_simulated:true}));
