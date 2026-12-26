const fs=require("fs"), path=require("path"), vm=require("vm"), crypto=require("crypto");
const root=path.resolve(__dirname,".."), cases=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));
const ctx={console,TextDecoder,Uint8Array,Uint16Array,Uint32Array,Float32Array,DataView,Set,Map,Math};
ctx.globalThis=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root,"app/src/main/assets/protocol.js"),"utf8"),ctx);
for (const c of cases) {
  let dec, start=performance.now();
  if (c.corrupt && ctx.VTProtocol.parseHeader(Buffer.from(c.corrupt,"hex"))) throw Error("corrupt payload accepted");
  for (const raw of c.packets) {
    const p=ctx.VTProtocol.parseHeader(Buffer.from(raw,"hex"));
    if (!p || !(p.flags & (c.flag || 64))) throw Error("bad Cauchy packet");
    if (!dec) dec=new ctx.VTProtocol.FountainDecoder(p.k,p.symbolSize,p.fileSize);
    dec.add(p.esi,p.payload,p.session,p.flags);
  }
  if (dec.complete()!==c.expected) throw Error("unexpected recovery state");
  if (c.expected && crypto.createHash("sha256").update(Buffer.from(dec.assemble())).digest("hex")!==c.sha256) throw Error("sha mismatch");
  // Separate sessions may use the same file hash but incompatible repair equations.
  for (const badFlag of [0, 16, 32, 48, (c.flag === 128 ? 64 : 128)]) {
    let rejected=false;
    try { dec.add(0,new Uint8Array(dec.symbolSize),1,badFlag); } catch (_) { rejected=true; }
    if (!rejected) throw Error(`mixed FEC mode ${badFlag} accepted`);
  }
  const end=performance.now();
  console.log(JSON.stringify({ok:true,large:!!c.large,complete:dec.complete(),packets:c.packets.length,
    monotonic_start_ms:Math.round(start*1000)/1000, monotonic_end_ms:Math.round(end*1000)/1000,
    elapsed_ms:Math.round((end-start)*1000)/1000, sha256:c.expected?c.sha256:null}));
}
