// Run with Node and the path to a Python with imagecodecs and NumPy.
// OpenEXR 3.5.4 writes the files and supplies the expected pixels.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

execFileSync(
  process.argv[2] ?? 'python3',
  [
    '-I',
    '-c',
    `
import hashlib, json, imagecodecs as ic, numpy as np
from pathlib import Path
hashes={}
v=np.arange(32*41,dtype='u4').reshape(32,41)
for mode in range(8):
    for dtype in ('f2','f4','u4'):
        pixels=(v%11*0.13+(v//41)%7).astype(dtype)
        if dtype=='u4': pixels=(v%11)*np.uint32(416777777)
        if mode==7: pixels[:16]=1
        data=ic.exr_encode(pixels,compression=mode)
        ref=ic.exr_decode(data)
        name=f'{mode}-{dtype}.exr'
        Path(name).write_bytes(data)
        hashes[name]=hashlib.sha256(ref.astype('>u4' if dtype=='u4' else '>f4').tobytes()).hexdigest()
Path('hashes.json').write_text(json.dumps(hashes,indent=2)+'\\n')
Path('parts.exr').write_bytes(ic.exr_encode(np.stack((v, v+2000)).astype('f4'),compression=3,frames=True))
Path('rgba.exr').write_bytes(ic.exr_encode(np.array([[[.25,.125,.5,.5],[0,0,0,0]]],dtype='f2'),compression=0))
Path('rgb.exr').write_bytes(ic.exr_encode(np.array([[[2,.5,-1],[.5,.125,0]]],dtype='f2'),compression=0))
`,
  ],
  { cwd: fileURLToPath(new URL('.', import.meta.url)) },
)
