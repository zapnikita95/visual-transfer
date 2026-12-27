from PIL import Image,ImageDraw
import os,struct,zlib,subprocess,json,hashlib,time,argparse,math,shutil
FF=os.environ.get('FFMPEG_BINARY') or shutil.which('ffmpeg')
W=832;N=192;HEADER=struct.Struct('>4sHHHII32sB63s');CAP=N*N//12-HEADER.size;GROUPS=4;MAX_SIZE=16*1024*1024
places=[3,5,6,7,9,10,11,12]
def encodebyte(b):
 c=[0]*13
 for j,pos in enumerate(places):c[pos]=(b>>(7-j))&1
 for p in (1,2,4,8):c[p]=sum(c[k] for k in range(1,13) if k&p)%2
 return ''.join(str(v) for v in c[1:])
table=[encodebyte(i) for i in range(256)]
def frame(i,n,size,digest,name,part,magic=b'VD02'):
 namefield=name.ljust(63,b'\0'); meta=struct.pack('>4sHHHI32sB63s',magic,i,n,len(part),size,digest,len(name),namefield);crc=zlib.crc32(meta+part);raw=HEADER.pack(magic,i,n,len(part),crc,size,digest,len(name),namefield)+part+b'\0'*(CAP-len(part));bits=''.join(table[b] for b in raw).ljust(N*N,'0');v=Image.new('L',(N,N));v.putdata([0 if x=='1' else 255 for x in bits]);im=Image.new('L',(W,W),255);im.paste(v.resize((768,768),Image.Resampling.NEAREST),(32,32));dr=ImageDraw.Draw(im)
 for x,y in [(16,16),(816,16),(816,816),(16,816)]:dr.rectangle((x-8,y-8,x+7,y+7),fill=0)
 return im

def write_video(path, frames, fps, size, pix_fmt, out_pix='yuv420p'):
 cmd=[FF,'-hide_banner','-loglevel','error','-y','-f','rawvideo','-pix_fmt',pix_fmt,'-s',size,'-r',str(fps),'-i','pipe:0','-an','-c:v','libx264','-preset','veryfast','-crf','12','-pix_fmt',out_pix,'-r','30','-movflags','+faststart',path]
 proc=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
 for image in frames:proc.stdin.write(image.tobytes())
 proc.stdin.close();err=proc.stderr.read();code=proc.wait()
 if code!=0:raise RuntimeError(err.decode(errors='replace'))

def main():
 p=argparse.ArgumentParser(description='Создать видео для автономной оптической передачи файла');p.add_argument('input');p.add_argument('output');p.add_argument('--fps',type=float,default=9.3);p.add_argument('--fec2',action='store_true');p.add_argument('--profile',choices=['vd02','vd03','vd04'],default=None);p.add_argument('--overhead',type=float,default=0.10);p.add_argument('--tiles',action='store_true');p.add_argument('--colors',type=int,choices=[2,4],default=2);p.add_argument('--inner',choices=['hamming','none'],default='hamming');p.add_argument('--interleave',action='store_true');p.add_argument('--grid',choices=['256x144','320x180','384x216','480x270'],default='320x180');p.add_argument('--striped',action='store_true',help='experimental VD04 stripe repair (requires a compatible scanner)');p.add_argument('--gf2',action='store_true',help='experimental VD04 two-parity GF(256) blocks (requires a compatible scanner)');p.add_argument('--gf10',action='store_true',help='experimental VD04 Cauchy GF(256) repair, 32+10 (requires a compatible scanner)');p.add_argument('--gf12',action='store_true',help='experimental VD04 Cauchy GF(256) repair, 32+12 (requires a compatible scanner)');p.add_argument('--gf-global',action='store_true',help='single VD04 Cauchy block, up to 128+64 symbols');p.add_argument('--spread',action='store_true',help='distribute VD04 source and repair states over time');p.add_argument('--pix-fmt',choices=['yuv420p','yuv444p'],default='yuv420p');a=p.parse_args();
 if not FF:raise RuntimeError('FFmpeg not found on PATH')
 if not (1<=a.fps<=30):raise ValueError('fps must be between 1 and 30')
 data=open(a.input,'rb').read();name=os.path.basename(a.input).encode('utf-8');
 if not data or len(data)>MAX_SIZE:raise ValueError('input must be 1 byte to 16 MiB')
 if not name or len(name)>63:raise ValueError('UTF-8 filename must be at most 63 bytes')
 profile=a.profile or ('vd03' if a.fec2 else 'vd02')
 if a.striped and profile!='vd04':p.error('--striped requires --profile vd04')
 if a.gf2 and profile!='vd04':p.error('--gf2 requires --profile vd04')
 if a.gf10 and profile!='vd04':p.error('--gf10 requires --profile vd04')
 if a.gf12 and profile!='vd04':p.error('--gf12 requires --profile vd04')
 if a.gf_global and profile!='vd04':p.error('--gf-global requires --profile vd04')
 if a.spread and profile!='vd04':p.error('--spread requires --profile vd04')
 if sum((a.gf_global,a.gf12,a.gf10,a.gf2,a.striped))>1:p.error('choose only one of --striped, --gf2, --gf10, --gf12, --gf-global')
 start=time.monotonic()
 if profile=='vd04':
  from vd04 import build_packets, iter_render_transfer, transmission_order
  from protocol import geometry_for
  packets,meta=build_packets(data,name,overhead=a.overhead,tiles=a.tiles,colors=a.colors,inner=a.inner,interleave=a.interleave,grid=a.grid,striped=a.striped,gf2=a.gf2,gf10=a.gf10,gf12=a.gf12,gf_global=a.gf_global)
  packets=transmission_order(packets, meta['session'], a.spread)
  meta['spread']=a.spread
  frames=iter_render_transfer(packets, meta)
  geo=geometry_for(meta['profile'])
  pix='rgb24' if a.colors==4 else 'gray'
  write_video(a.output, frames, a.fps, f"{geo['canvas_w']}x{geo['canvas_h']}", pix, a.pix_fmt if a.colors==4 else 'yuv420p')
  meta.update({'fps':a.fps,'duration_seconds':len(packets)/a.fps,'original_bytes':len(data),'filename':name.decode(),'mp4_bytes':os.path.getsize(a.output),'seconds':round(time.monotonic()-start,2),'canvas':[geo['canvas_w'],geo['canvas_h']]})
  print(json.dumps(meta,ensure_ascii=False));return
 digest=hashlib.sha256(data).digest();parts=[data[i:i+CAP] for i in range(0,len(data),CAP)];n=len(parts)
 if profile=='vd03':
  from visual_parity import build_parity
  parity=build_parity(parts,CAP);magic=b'VD03'
 else:
  parity=[bytearray(CAP) for _ in range(GROUPS)]
  for i,part in enumerate(parts):
   out=parity[i%GROUPS]
   for j,b in enumerate(part):out[j]^=b
  parity=[bytes(x) for x in parity];magic=b'VD02'
 frames=[frame(i,n,len(data),digest,name,part,magic) for i,part in enumerate(parts+parity)]
 write_video(a.output, frames, a.fps, '832x832', 'gray')
 print(json.dumps({'format':magic.decode('ascii'),'data_frames':n,'parity_frames':len(parity),'fps':a.fps,'duration_seconds':len(frames)/a.fps,'original_bytes':len(data),'payload_per_frame':CAP,'filename':name.decode(),'sha256':digest.hex(),'mp4_bytes':os.path.getsize(a.output),'seconds':round(time.monotonic()-start,2)},ensure_ascii=False))
if __name__=='__main__':main()
