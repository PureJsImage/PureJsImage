# Read an HTJ2K picture

## Quick Answer

Use `jpeg2000Codec` for a JPH file or a raw HTJ2K stream. Use the scientific
DICOM reader for an encapsulated frame. HTJ2K decoding is experimental and
needs a version after 0.29.0.

This Node.js example reads a small lossless picture from the repository.
Run it from the root of a built checkout as an ES module.

```js
import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpeg2000Codec } from 'purejsimage/codecs/jpeg2000'

const images = createImageLibrary([jpeg2000Codec])
const bytes = await readFile('tests/fixtures/htj2k/tiny.jhc')
const image = await images.open(bytes)
const { width, height, data } = await image.toRaw()
console.log(width, height, [...data]) // 2 2 [1, 2, 3, 4]
```

In a browser, import `createImageLibrary` from `purejsimage/browser` and
pass a File or fetched bytes to `open`.

## Choose the samples

- For display, `toRaw()` scales the sample range to bytes. For signed
  samples, zero is midgray.
- For the stored values of signed or high precision images, use
  `jp2Reader` from `purejsimage/scientific/readers/jp2`. It returns the
  components after the inverse component transform. Unsigned components
  below eight bits expand to the range 0 to 255.
- For a monochrome DICOM Part 10 file, use `createDicomReader()` from
  `purejsimage/scientific/readers/dicom`. Read a frame with `readPlane`
  and a zero-based index on the `frame` axis. The transfer syntaxes
  `1.2.840.10008.1.2.4.201` and `.202` require lossless data. The latter
  also requires RPCL order. Syntax `.203` permits lossy data. Stored values
  have no window or rescale applied.

## Limits

A raw stream has no channel labels. The decoder assumes gray, RGB or
straight RGBA for one, three or four components. It treats matching 4:2:0
or 4:2:2 subsampling as YCbCr in raw three-component streams and in JPH
when color is marked unknown. Use JPH with explicit channel and color
information for other layouts.

The [JPEG 2000 limits](codecs/jpeg2000-codec-support.md) apply. A crop reads the
whole compressed stream and its packet headers. If a source can reuse its read
buffer, the decoder keeps a copy of the compressed bytes. It reconstructs only
the tiles that touch the crop. It keeps their component planes for one tile
row at a time. A single large tile can still require full component planes
even for a one-pixel crop. A reduced decode skips finer wavelet levels. The HT
decoder reuses one block of up to 4,096 coefficients per tile component.

A block can have one cleanup pass and its refinement. The cleanup needs at
least two bytes. If it has fewer, ask for a new copy or export the original
picture again. An empty packet is allowed. If a later quality layer adds a
second cleanup to a block, export with one quality layer.

HT and classic coding can differ by tile or component. If the file switches
coders within a tile component, export it with one coder per component.
For Part 2 wavelet extensions, export with the standard 5/3 or 9/7 wavelet.
If a file stores a region of interest at higher quality, export it without one.
PureJsImage has no HTJ2K encoder.
