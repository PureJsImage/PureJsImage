# Compare detector counts in a strontium titanate scan

[Open the 4D-STEM example](https://purejsimage.com/4d-stem/?sample=merlin). Compare the marked position with
the top left. Switch from **Outer ring** to **Center disk**. The brighter position changes.
These are sums of recorded detector counts. The colors use a separate square root stretch
between the 1st and 99th percentiles of each view.

| Scan (x, y), zero-based | Original (x, y) | Ring, 45 to 75 pixels | Disk, 0 to 15 pixels |
| --- | --- | ---: | ---: |
| (6, 6) | (41, 82) | 6,460 | 19,085 |
| (0, 0) | (35, 76) | 3,973 | 25,190 |

## Repeat with PureJsImage 0.28.0

Download [sto.mib.gzip](sto.mib.gzip) and [sto.hdr](sto.hdr) into a fresh directory.
The in-page download button saves the first file as `sto.mib.gz`. Use that name
in the first command if needed.

```sh
gzip -dc sto.mib.gzip > sto.mib
npm install purejsimage@0.28.0
```

Save this as `check.mts` beside the files and run `node check.mts` with Node.js 26.

```ts
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { mibReader } from 'purejsimage/scientific/readers/mib'

const doc = await mibReader.open(await createScientificPathContext('sto.mib'))
const scan = await doc.openDataset('diffraction')
for (const i of [0, 6]) {
  let ring = 0
  let disk = 0
  for await (const b of scan.readPlane({
    displayAxes: ['kx', 'ky'],
    fixedIndices: [{ axisId: 'scanX', index: i }, { axisId: 'scanY', index: i }],
  })) {
    for (let y = 0; y < b.height; y++) {
      for (let x = 0; x < b.width; x++) {
        const r2 = (b.x + x - 123) ** 2 + (b.y + y - 129) ** 2
        const value = b.data[y * b.stride + x]
        if (value === undefined) throw new Error('Short U08 row')
        if (r2 >= 45 ** 2 && r2 <= 75 ** 2) ring += value
        if (r2 <= 15 ** 2) disk += value
      }
    }
  }
  console.log(i, i, ring, disk)
}
```

The reader returns the 256 × 256 detector plane with the stored rows reversed.
The authors give the beam center at column 123, row 126 in file order. That makes
the reference pixel (123, 129) in the returned plane. The viewer measures from pixel
edges, so the center controls read (123.5, 129.5). Both radii include pixel centers
on the boundary. The ring includes 11,316 pixels and the disk includes 709. These
are illustrative regions. The sample supplies no fitted defocus or phase reference.

## Credit and original data

Achim Strauch, Alexander Clausen, Dieter Weber and Knut Müller-Caspary (2021).
[High-resolution 4D STEM dataset of SrTiO3 along the [1 0 0] axis at high magnification](https://doi.org/10.5281/zenodo.5113449).
Zenodo, version 1, accessed 2026-12-20.
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
PureJsImage selected a 12 × 12 scan region, combined the original frames, replaced the
acquisition header and compressed the result. Keep this credit with the data.
See the [record and license](https://zenodo.org/records/5113449) and
[associated paper](https://arxiv.org/abs/2106.13457).

The [original ZIP](https://zenodo.org/records/5113449/files/20200518%20165148.zip?download=1)
is 176,555,935 bytes. Its published MD5 is `1b7650d5ed35685cb0c6326c22663c28`.
Its SHA-256 is `c9ab6d029607de333917bdad614c74aef188e170797c41da13a1202dd86e31eb`.
The archive contains one 128 × 128 scan in 64 numbered MIB files and a separate
`20200518 165148/default.hdr`. The authors report 12.7 pm scan steps. This example
uses pixel indices and applies no physical rotation, registration or calibration.

## Rebuild the crop

Cache the original ZIP once and run the command from a PureJsImage checkout using
the version of Node.js in `.nvmrc`.

```sh
node scripts/real-demos/merlin.ts "/path/to/20200518 165148.zip"
```

The script verifies the whole archive before reading the selected members. Inside
`20200518 165148/`, take `default39.mib` through `default44.mib` in numerical order.
Each file holds two rows of 128 frames. Select columns 35 through 46 inclusive in each
row. These are original scan rows 76 through 87. Each frame still has its original
384-byte header, sequence number, timestamp and 65,536 U08 detector samples.
The replacement HDR records the crop dimensions and credit. It omits workstation
configuration paths, hardware identifiers and settings from the original HDR.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| sto.mib.gzip | 1,581,585 | `06b411be58705324ba0151f595fc6482661dbf87a12574d31f4e9a49ba3e44c9` |
| sto.mib | 9,492,480 | `4760bb70737395366de0bdda01e55777eb53c5325efc150418983796f2d5ee0c` |
| sto.hdr | 359 | `a6fcbec0b298b9f305d11b1c3df5199fa1ef800c837485178d793ae871d47d8e` |

An independent NumPy read of the source frames, RosettaSciIO 0.16.0 and PureJsImage
0.28.0 gave identical arrays. All 9,437,184 uint8 samples in C order (scan Y, scan X,
detector Y, detector X) sum to 13,003,396. The array SHA-256 is
`23e79bbe099d24046a33476d190597226985cda733c72dd096fdfeb3027ce58c`.

The [link preview](../../../assets/4d-stem-explorer.png) shows the default outer ring
at (6, 6) in Chrome. It uses the two rendered views with controls hidden and a credit
line added. The 1200 × 630 PNG is 113,156 bytes. Its SHA-256 is
`d1366b0cada80756184a68c9df4f25eb29e64fddfa854cb6313df035082e6cb3`.
