const fs = require("fs"), path = require("path"), vm = require("vm"), crypto = require("crypto");
const root = path.resolve(__dirname, ".."), fixture = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const ctx = {console, TextDecoder, Uint8Array, Uint16Array, Uint32Array, Float32Array, DataView, Set, Map, Math};
ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root,"app/src/main/assets/protocol.js"),"utf8"),ctx);
const P = ctx.VTProtocol;
for (let first=0;first<7;first++) for (let second=first+1;second<7;second++) {
  let dec;
  for (const esi of [0,1,2,3,4,5,6,7,8]) {
    if (esi===first || esi===second) continue;
    const p=P.parseHeader(Buffer.from(fixture.packets[esi],"hex"));
    if (!p || !(p.flags & 32)) throw Error("packet/flags");
    if (!dec) dec=new P.FountainDecoder(p.k,p.symbolSize,p.fileSize);
    dec.add(p.esi,p.payload,p.session,p.flags);
  }
  if (!dec.complete() || crypto.createHash("sha256").update(Buffer.from(dec.assemble())).digest("hex")!==fixture.sha256)
    throw Error(`failed erasures ${first},${second}`);
}
console.log(JSON.stringify({ok:true, pairs:21, sha256:fixture.sha256}));
