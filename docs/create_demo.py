import hashlib, pathlib, sys
root=pathlib.Path(__file__).resolve().parents[1]; sys.path.insert(0,str(root/'sender'))
import encoder
from PIL import Image
payload=bytes((i*73+i//257)%256 for i in range(15000)); digest=hashlib.sha256(payload).digest(); parts=[payload[i:i+encoder.CAP] for i in range(0,len(payload),encoder.CAP)]
frames=[encoder.frame(i,len(parts),len(payload),digest,b'demo.bin',part,b'VD03').resize((320,320),Image.Resampling.NEAREST).convert('P') for i,part in enumerate(parts)]
frames[0].save(root/'docs'/'demo.gif',save_all=True,append_images=frames[1:],duration=450,loop=0,optimize=False)
