"""One-shot playback through scan.js and a simulated MediaStream in headless Chrome."""
import argparse
import json
import pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
REPLAY = """async ({url,seed,tear})=>{
 url=URL.createObjectURL(await (await fetch(url)).blob());
 const src = document.createElement('video'), c = document.createElement('canvas');
 c.width=1080; c.height=1920;
 const previous=document.createElement('canvas');
 previous.width=1600; previous.height=900;
 const prev=previous.getContext('2d',{alpha:false});
 const ctx = c.getContext('2d',{alpha:false});
 src.muted=true; src.playsInline=true;
 await new Promise((ok,fail)=>{src.onloadeddata=ok;src.onerror=()=>fail(Error('source'));src.src=url;});
 const stream=c.captureStream(0), track=stream.getVideoTracks()[0];
 navigator.mediaDevices.getUserMedia=async()=>stream;
 let sent=0, mixed=0, ended=false, last=-1;
 function tick(now,meta) {
   const i=Math.floor(meta.mediaTime*30+.01), phase=i+seed;
   ctx.save();ctx.fillStyle='#adb1b0';ctx.fillRect(0,0,c.width,c.height);
   ctx.translate(540+40*Math.sin(phase*.10)+5*Math.cos(phase*2),960+44*Math.cos(phase*.09));
   ctx.rotate(-Math.PI/2+.045*Math.sin(.08*phase));
   const w=1410+60*Math.sin(.05*phase), h=w*9/16;
   ctx.filter='blur(1px)';
   const state=Math.floor(i/2);
   if(state%8!==seed%8) {
     ctx.drawImage(src,-w/2,-h/2,w,h);
     if(tear && last>=0 && last!==state) {
       // First exposure of a transition contains two consecutive states.
       ctx.beginPath();ctx.rect(-w/2,-h/2,w*(.5+.28*Math.sin(i)),h);ctx.clip();
       ctx.drawImage(previous,-w/2,-h/2,w,h);
       mixed++;
     }
   }
   if(last!==state) prev.drawImage(src,0,0);
   last=state;
   ctx.restore(); track.requestFrame(); sent++;
   if(!ended) src.requestVideoFrameCallback(tick);
 }
 const scan=document.querySelector('#liveStart').onclick();
 ctx.fillRect(0,0,10,10);track.requestFrame();
 src.requestVideoFrameCallback(tick);
 const start=performance.now();
 await src.play();
 await Promise.race([scan, new Promise((_,reject)=>setTimeout(()=>reject(Error('stream timeout')),4000))]);
 let status=document.querySelector('#status');
 while(!src.ended && !status.querySelector('a') && performance.now()-start<13000)
   await new Promise(r=>setTimeout(r,25));
 ended=true;src.pause();
 if(!status.querySelector('a')) await new Promise(r=>setTimeout(r,300));
 const link=status.querySelector('a');
 let hash=null;
 if(link) {
   const data=await (await fetch(link.href)).arrayBuffer();
   hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');
 }
 return {seed,mixed,hash,elapsedMs:Math.round(performance.now()-start),sent,
   mediaTime:src.currentTime,muted:track.muted,status:status.textContent,diag:document.querySelector('#diagnostics').textContent,preview:!!document.querySelector('#preview img')};
}"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mp4", type=pathlib.Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--tear", action="store_true")
    parser.add_argument("--assets", type=pathlib.Path, default=ROOT/"app/src/main/assets")
    args = parser.parse_args()
    results = []
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel="chrome", headless=True)
        for seed in range(args.runs):
            page = chrome.new_page(viewport={"width": 392, "height": 835})
            page.on("pageerror", lambda error: print(str(error)))
            # One intercepted origin lets a canvas capture the movie without
            # tainting the stream. Nothing leaves the local browser.
            routes = {"https://vt.test/"+name: args.assets/name for name in
                      ("index.html", "scan.js", "protocol.js", "legacy.js", "locate.js")}
            routes["https://vt.test/input.mp4"] = args.mp4
            page.route("**/*", lambda r: r.fulfill(path=routes[r.request.url])
                       if r.request.url in routes else r.abort())
            page.goto("https://vt.test/index.html")
            page.set_default_timeout(18000)
            row = page.evaluate(REPLAY, dict(url="https://vt.test/input.mp4", seed=seed, tear=args.tear))
            page.close()
            print(json.dumps(row), flush=True)
            results.append(row)
        chrome.close()
    assert results and all(r["hash"] == args.sha256.lower() and r["preview"] for r in results)


if __name__ == "__main__":
    main()
