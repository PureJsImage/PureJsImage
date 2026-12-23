# Pillars of Creation in H-alpha

Jeff Hester and Paul Scowen (Arizona State University), and [NASA](https://www.nasa.gov/)/[ESA](https://www.esa.int/)

[ESA/Hubble image credit](https://esahubble.org/images/opo9544a/) ·
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ·
[Original observation files](https://esahubble.org/projects/fits_liberator/eagledata/)

PureJsImage cropped the Hubble WFPC2 F656N image and wrote a new FITS header.
The [explorer](/scientific/?sample=eagle) uses a linear Magma color scale from
25 to 235 for display. The file keeps the original float32 values. Its source
has no `BUNIT` card, so these readings have no assigned unit.

## Read the two pixels

Download [pillars-f656n.fits](/demo-data/scientific/eagle/pillars-f656n.fits).
Run `npm install purejsimage@0.28.0` in an empty folder. Save this as
`eagle.mts` beside the file and run `node eagle.mts pillars-f656n.fits` with
Node.js 26. To check the full source, extract `656nmos.fits` from the
[original ZIP](https://esahubble.org/static/projects/fits_liberator/datasets/eagle/656nmos.zip)
and run `node eagle.mts 656nmos.fits`.

```ts
import { readFile } from 'node:fs/promises'
import { rasterBlockToNumericTile } from 'purejsimage/scientific'
import { openFits } from 'purejsimage/scientific/readers/fits'

const path = process.argv[2]
if (!path) throw new Error('Pass the cutout or the original FITS file')
const file = await openFits(await readFile(path))
const image = await file.openImage(0)
const crop = image.sizeX === 640 && image.sizeY === 480
if (!crop && (image.sizeX !== 1600 || image.sizeY !== 1600)) throw new Error('Unexpected size')

for (const [sourceX, sourceY] of [[871, 728], [728, 871]] as const) {
  const x = sourceX - (crop ? 448 : 0)
  const y = sourceY - (crop ? 640 : 0)
  for await (const block of image.readPlane({ x, y, width: 1, height: 1, z: 0, t: 0 })) {
    const tile = rasterBlockToNumericTile(block)
    console.log(x, y, tile.data[0])
    tile.release()
  }
}
```

Coordinates start at zero and follow FITS array order. The explorer puts
the first row at the top. Add 448 to x and 640 to y to find a source pixel.

| Cutout (x, y) | Original (x, y) | Value |
| --- | --- | --- |
| (423, 88) | (871, 728) | 121.8614273071289 |
| (280, 231) | (728, 871) | 55.2872200012207 |

## Source and changes

The [ESA/Hubble dataset index](https://esahubble.org/projects/fits_liberator/datasets/)
identifies these FITS files as images. Its Eagle Nebula page links the
656 nm image file and the image credit above. The
[ESA/Hubble usage policy](https://esahubble.org/copyright/) covers the image under
CC BY 4.0. We found no separate terms in either FITS header or in the single-member
ZIP on 2026-12-20. Retain the full credit and links when sharing this image.
The license applies to the image independently of the library's MIT license.

The primary image is a 1600 × 1600 mosaic. We selected columns 448 through
1087 and rows 640 through 1119 inclusive, with no flip, resampling or change in
scale. The straight seams in the mosaic are present in the source. The 640 × 480
cutout records the target, instrument, filter, credit, license, source, crop
origin and checksums. We omitted the original sky coordinates, other instrument
metadata and the separate ASCII table in HDU 1. Use the original for those.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `656nmos.zip` | 6,389,965 | `55a6f5f751220980e2307fae9f98d680c9e884898a48a4d0c40b687eaa91ba83` |
| `656nmos.fits` | 10,298,880 | `9c1c87da9e992cbaa784edca8d480afed504374ef9b7b8cc3632281427f06fe4` |
| `pillars-f656n.fits` | 1,232,640 | `4e4c1e0b59021314b3a478e8174642313182d84c6cbaf0a7669e52f483b19e43` |

## Rebuild and check

From the PureJsImage repository root, download the ZIP once into a local
cache. The script verifies its size and SHA-256 before checking the member
name, CRC-32 (`932be2fd`), size and SHA-256. It verifies the output before
replacing the site file. Normal builds use the checked-in cutout.

```sh
cache="${XDG_CACHE_HOME:-$HOME/.cache}/purejsimage"
mkdir -p "$cache"
curl -fL --max-filesize 6389965 -o "$cache/656nmos.zip" \
  https://esahubble.org/static/projects/fits_liberator/datasets/eagle/656nmos.zip
node scripts/real-demos/eagle.ts "$cache/656nmos.zip"
```

Astropy 8.0.3 and NumPy 2.5.5 independently verified all 307,200 samples and
the FITS checksums. The big-endian float32 bytes from
`fits.getdata('656nmos.fits', ext=0)[640:1120, 448:1088].tobytes()` have
SHA-256 `6e642f327c6061ed2aa2b20ed28fcd9e9db848e513b9ab36f0dc749df7eaad40`.
