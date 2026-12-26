const fs=require("fs"),path=require("path"),vm=require("vm");
const root=path.resolve(__dirname,".."), f=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));
const elements={}; function el(id) {return elements[id] ||= {textContent:"",style:{},append(){},getContext(){return {};},files:[]};}
const ctx={document:{querySelector:el,createElement:()=>el("canvas")},console,TextDecoder,Uint8Array,Uint16Array,Uint32Array,Float32Array,DataView,Set,Map,Math,Date,URL,Blob,Promise,
  atob:s=>Buffer.from(s,"base64").toString("binary"),VTLegacy:{clearSession(){}},AndroidBridge:{startNative(){},stopNative(){}}};
ctx.globalThis=ctx;ctx.window=ctx;vm.createContext(ctx);
for(const file of ["protocol.js","scan.js"])vm.runInContext(fs.readFileSync(path.join(root,"app/src/main/assets",file),"utf8"),ctx);
function packet(raw) {const p=ctx.VTProtocol.parseHeader(Buffer.from(raw,"hex"));if(!p)throw Error("bad packet");return {...p,payload:Buffer.from(p.payload).toString("base64")};}
for (const mode of Object.keys(f)) {
  el("#nativeStart").onclick();
  ctx.VTNative.onPacket(packet(f[mode][0]));
  if(!el("#status").textContent.includes("Собрано 1 из"))throw Error(mode+": first packet rejected");
  for (const other of Object.keys(f)) if(other!==mode){
    ctx.VTNative.onPacket(packet(f[other][1]));
    if(!el("#status").textContent.includes("Собрано 1 из"))throw Error(`${mode}: mixed ${other} accepted`);
  }
  ctx.VTNative.onPacket(packet(f[mode][1]));
  if(!el("#status").textContent.includes("Собрано 2 из"))throw Error(mode+": next packet rejected");
}
console.log(JSON.stringify({ok:true,modes:Object.keys(f),mixed_pairs_rejected:20,scope:"simulated native JSON bridge, not Android camera"}));
