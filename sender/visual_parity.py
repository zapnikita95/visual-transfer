"""Experimental parity helper: 4 groups, XOR and GF(256), not a wire protocol."""
CAP=2958; GROUPS=4; POLY=0x11d
def mul(a,b):
 out=0
 while b:
  if b&1:out^=a
  a<<=1
  if a&256:a^=POLY
  b>>=1
 return out
def build_parity(parts,cap=CAP):
 if not isinstance(cap,int) or cap<1:raise ValueError('invalid cap')
 if not parts or len(parts)>GROUPS*255:raise ValueError('requires 1..1020 parts')
 if any(not isinstance(p,(bytes,bytearray)) or not p or len(p)>cap for p in parts):raise ValueError('invalid part')
 if any(len(p)!=cap for p in parts[:-1]):raise ValueError('only last part may be short')
 tables=[bytes(mul(i,j) for j in range(256)) for i in range(256)];result=[]
 for g in range(GROUPS):
  x=bytearray(cap);y=bytearray(cap);coefficient=1
  for i in range(g,len(parts),GROUPS):
   table=tables[coefficient]
   for k,v in enumerate(parts[i]):x[k]^=v;y[k]^=table[v]
   coefficient=mul(coefficient,2)
  result.append((bytes(x),bytes(y)))
 return [result[g][0] for g in range(GROUPS)]+[result[g][1] for g in range(GROUPS)]
