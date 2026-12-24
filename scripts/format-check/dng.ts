import type { Oracle } from './oracle.ts'
import type { Plane } from './pixels.ts'

// The independent oracle uses tifffile for both tags and samples. NumPy solves the
// color equations in double precision. SciPy interpolates the gain maps.
// Fail on corrections this calculation cannot check.
const reference = `import numpy as np, tifffile as tf, struct
from scipy.ndimage import map_coordinates
f=tf.TiffFile(path)
p,=[q for root in f.pages for q in [root,*list(root.pages or [])] if q.photometric in (32803,34892) and not q.is_reduced]
tags={i.code:i for q in [f.pages[0],p] for i in q.tags.values()}
def n(k,default):
 if k not in tags:return np.atleast_1d(default)
 t=tags[k]
 a=np.atleast_1d(t.value).astype(float)
 return a[::2]/a[1::2] if t.dtype in (5,10) else a
def ops(k):
 if k not in tags:return
 b=tags[k].value
 off=4
 for _ in range(struct.unpack_from('>I',b)[0]):
  id,version,flags,size=struct.unpack_from('>4I',b,off)
  off+=16
  yield id,b[off:off+size]
  off+=size

C=p.samplesperpixel
top,left,bottom,right=n(50829,[0,0,p.imagelength,p.imagewidth]).astype(int)
H,W=bottom-top,right-left
w,h=np.floor(n(50720,[W,H])+.5).astype(int)
assert (w,h)==(int(sys.argv[2]),int(sys.argv[3])), 'DNG crop dimensions differ'
dx,dy=np.floor(n(50719,[0,0])+.5).astype(int)
Y,X=np.mgrid[0:33,0:33]
Y=dy+Y*(h-1)//32
X=dx+X*(w-1)//32

# Invert the output geometry before sampling the CFA.
gain=1
for op,b in reversed(list(ops(51022))):
 assert op in (1,3)
 *k,cx,cy=struct.unpack_from('>8d' if op==1 else '>7d',b,4 if op==1 else 0)
 cx*=W;cy*=H
 u=X+.5-cx;v=Y+.5-cy
 r2=(u*u+v*v)/(max(cx,W-cx)**2+max(cy,H-cy)**2)
 if op==3:gain=np.polynomial.polynomial.polyval(r2,[1,*k])
 else:
  scale=np.polynomial.polynomial.polyval(r2,k[:4])
  assert k[4:]==[0,0]
  X=(u*scale+cx-.5).clip(0,W-1)
  Y=(v*scale+cy-.5).clip(0,H-1)
a=p.asarray(maxworkers=1).reshape(p.imagelength,p.imagewidth,C)
assert not list(ops(51008))
black=n(50714,[0]*C).reshape(*n(50713,[1,1]).astype(int),C)
white=n(50717,2**p.bitspersample-1)
lut=n(50712,[])
def sample(y,x):
 raw=a[top+y,left+x]
 if len(lut):raw=lut[raw.clip(max=len(lut)-1)]
 assert 50715 not in tags and 50716 not in tags
 z=((raw-black[y%len(black),x%black.shape[1]])/(white-black.max((0,1)))).clip(0,1)
 for op,b in ops(51009):
  y0,x0,y1,x1,c,num,sy,sx=struct.unpack_from('>8I',b)
  mask=(y>=y0)&(y<y1)&(x>=x0)&(x<x1)&((y-y0)%sy==0)&((x-x0)%sx==0)
  if op==9:
   rows,cols,dv,du,oy,ox,count=struct.unpack_from('>II4dI',b,32)
   assert count==num==1
   grid=np.frombuffer(b,'>f4',offset=76).reshape(rows,cols)
   mult=map_coordinates(grid,[((y+.5)/H-oy)/dv,((x+.5)/W-ox)/du],order=1,mode='nearest')
   z[...,c][mask]*=mult[mask]
  else:
   assert op==8 and num==1
   z[...,c][mask]=np.polynomial.polynomial.polyval(z[...,c][mask],np.frombuffer(b,'>f8',offset=36))
 return z

# Apply the Malvar filters as a bank of 5 by 5 convolutions.
def mirror(x,N):return N-1-abs(N-1-abs(x))
def rgb(y,x):
 if p.photometric==34892:return np.broadcast_to(sample(y,x),(*x.shape,3))
 cfa=np.frombuffer(tags[33422].value,'u1').reshape(2,2)
 color=cfa[y%2,x%2]
 i,j=np.mgrid[-2:3,-2:3]
 tile=sample(mirror(y[...,None,None]+i,H),mirror(x[...,None,None]+j,W))[...,0]
 G=np.array([[0,0,-1,0,0],[0,0,2,0,0],[-1,2,4,2,-1],[0,0,2,0,0],[0,0,-1,0,0]])/8
 R=np.array([[0,0,.5,0,0],[0,-1,0,-1,0],[-1,4,5,4,-1],[0,-1,0,-1,0],[0,0,.5,0,0]])/8
 B=np.array([[0,0,-1.5,0,0],[0,2,0,2,0],[-1.5,0,6,0,-1.5],[0,2,0,2,0],[0,0,-1.5,0,0]])/8
 g,r,v,b=np.einsum('ijkl,mkl->mij',tile,[G,R,R.T,B])
 return np.stack([np.where(color==c,tile[:,:,2,2],np.where(color==1,np.where(cfa[y%2,1-x%2]==c,r,v),g if c==1 else b)) for c in range(3)],axis=2)
ix=X.astype(int);iy=Y.astype(int)
if X.dtype.kind=='f':
 camera=sum(rgb((iy+j).clip(max=H-1),(ix+i).clip(max=W-1))*(abs(X-ix-1+i)*abs(Y-iy-1+j))[...,None] for i in range(2) for j in range(2))
else:camera=rgb(iy,ix)
camera=camera*np.asarray(gain)[...,None]

# Solve for the white point in camera coordinates.
ev=n(50730,0)[0]+n(51109,0)[0]
t=0
if p.photometric==34892 and C==1:
 linear=camera
else:
 neutral=n(50728,[]);neutral/=max(neutral)
 def mix(k):
  m=n(k,np.eye(3).flatten())
  return ((1-t)*m+t*n(k+1,m)).reshape(3,3)
 for step in range(13):
  cal=np.diag(n(50727,[1]*3))@mix(50723)
  inverse=np.linalg.inv(cal@mix(50721))
  wp=inverse@neutral
  if 50722 not in tags or step==12:break
  x,y,_=wp/sum(wp)
  u=(x-.332)/(.1858-y)
  temp=np.polyval([449,3525,6823.3,5520.33],u)
  lo,hi=[1/{17:2856,21:6504}[tags[k].value] for k in (50778,50779)]
  weight=np.clip((1/temp-lo)/(hi-lo),0,1)
  if abs(t-weight)<.0001:break
  t=weight
 if 50964 in tags:
  m=mix(50964)@np.diag(1/np.linalg.solve(cal,neutral))@np.linalg.inv(cal)
  wp=[.96422,1,.82521]
 else:
  m=inverse/wp[1];wp=wp/wp[1]
 br=np.array([[.8951,.2664,-.1614],[-.7502,1.7135,.0367],[.0389,-.0685,1.0296]])
 adapt=np.linalg.solve(br,np.diag((br@[.95047,1,1.08883])/(br@wp))@br)
 srgb=np.array([[3.2404542,-1.5371385,-.4985314],[-.969266,1.8760108,.041556],[.0556434,-.2040259,1.0572252]])
 linear=np.minimum(camera,neutral)@(srgb@adapt@m).T
linear*=2**ev
z=linear.clip(0,1)
ref=np.rint(255*np.where(z<=.0031308,12.92*z,1.055*z**(1/2.4)-.055)).astype('u1')
sys.stdout.buffer.write(ref.tobytes())`

export async function checkDevelopment(oracle: Oracle, view: Plane) {
  const { width, height } = view
  const expected = oracle.python(reference, String(width), String(height))
  const actual = new Uint8Array(33 * 33 * 3)
  // Include all four crop edges. Read the whole picture but keep just the grid.
  let row = 0,
    first = 0
  for await (const block of view.read()) {
    while (row < 33) {
      const y = Math.floor((row * (height - 1)) / 32) - first
      if (y >= block.height) break
      if (y < 0) throw Error('Missing DNG output row')
      for (let column = 0; column < 33; column++) {
        const at = y * block.stride + 3 * Math.floor((column * (width - 1)) / 32)
        actual.set(block.data.subarray(at, at + 3), 3 * (row * 33 + column))
      }
      row++
    }
    first += block.height
  }
  if (row !== 33 || first !== height) throw Error('Incomplete DNG output')
  oracle.record('DNG development', actual, expected, 1)
}
