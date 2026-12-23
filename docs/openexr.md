---
unreleased: true
---

# Read OpenEXR images

## Quick Answer

For a single part with full-resolution HALF or FLOAT RGB channels, `convert`, `preview`,
`openImage`, `locate` and `compare` use the color picture by default. Alpha, when present,
also needs to be full-resolution HALF or FLOAT. For UINT or subsampled color, choose a
channel such as `{ file, channel: 'R' }` to read its samples.

The color picture clips linear light above 1 at 0 EV. Choose a channel
by name to work with its original values. With a single channel, `openImage` keeps its
numbers. `readPoint` and `extract` always read the original samples.

This experimental reader needs a version after 0.29.0. The sample below runs in Node.js from
the built repository. It uses [a two-pixel image](../tests/fixtures/exr/rgb.exr) whose first
red value is 2. The PNG shows it as 255.

```js
import { writeFile } from 'node:fs/promises'
import { convert, openImage } from 'purejsimage'
import { extract, readPoint } from 'purejsimage/inspect'

const file = 'tests/fixtures/exr/rgb.exr'
const red = { file, channel: 'R' }
const point = await readPoint(red, { x: 0, y: 0 })
console.log(point.value, point.sampleType) // 2 float32
const pixels = await openImage(red).pixels()
console.log(pixels.data[1]) // 0.5

const plane = await extract(red)
await writeFile('red.npy', plane.npy)
const picture = await convert(file, { format: 'png' })
console.log(picture.report)
await writeFile('preview.png', picture.bytes)
```

## Pick a part, level or channel

Channel names are case sensitive. Use `'Z'` for depth or `'diffuse.R'` for the red channel
of a layer with that name. A unique name selects its dataset. When several parts have the
same name for a channel, pass a zero-based `dataset` too. Numeric channel indices are local
to that dataset. Use names when comparing files. A new channel can change both the
dataset number and the channel index.

Each part has a dataset for each sample type and grid. Parts follow the file order. Within
a part, the first channel of each group in the channel list sets the dataset order.
HALF and FLOAT share a float32
dataset when their sampling matches. UINT uses uint32. A channel sampled every other row
and column has half the width and height. There are no invented samples between them.
NaNs, infinities and signed zero survive a plane read. A point reports nonfinite samples
as strings and marks them invalid.

The message of the [inspection report](inspect.md) lists the usual channel names, such as `R`, `Z` and
`diffuse.R`. It counts the others, because a file can put any text in a name. To see all of them in
Node.js, open the document with the separate reader.

```js
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { exrReader } from 'purejsimage/scientific/readers/exr'

const context = await createScientificPathContext('tests/fixtures/exr/parts.exr')
const doc = await exrReader.open(context)
for (const [dataset, part] of doc.datasets.entries()) {
  console.log(dataset, part.name, part.descriptor.metadata['purejsimage:exr'])
}
await doc.close?.()
```

- Pixel (0, 0) starts at the data window. The point's position includes its file coordinates.
  The metadata gives both windows and the pixel aspect ratio. Display output uses square pixels.
- Level 0 has full resolution. For a smaller level, select a channel and pass `level` in
  the options, as in `openImage(file, { channel: 'R', level: 1 })`. The default RGB
  picture uses level 0. For ripmaps, the
  horizontal level changes first. The metadata lists each pair as `[xLevel, yLevel]`.
- For a small area use `extract(file, { channel: 'R', region: { x: 0, y: 0, width: 256, height: 256 } })`
  on an image at least that large. A URL needs a server that supports HTTP Range. The reader
  looks up only the tiles or scan line blocks that touch the area. Each block contains all
  channels. HTTP buffering can fetch nearby bytes too.

## How the preview looks

For one part, conversion uses the full-resolution R, G and B channels and assumes linear
sRGB primaries. It does not transform other primaries. It divides by positive alpha before
display. With zero alpha the preview pixel is transparent black. The preview clips values
to 0 through 1, maps NaNs to black and applies the sRGB transfer curve for 8-bit output.
If RGB is absent, it shows Y in gray, including in Y/RY/BY files. It can also show a lone
floating-point channel. For a different range, choose a channel by name or index and a
[display range](convert.md) or work with the extracted samples.

## Limits

The reader supports uncompressed data, RLE, ZIPS, ZIP, PIZ, PXR24, B44 and B44A.
PXR24 loses precision in FLOAT. B44 and B44A lose precision in HALF. ZIP, ZIPS and
PXR24 need `DecompressionStream`. Headers are limited to 4 MiB, decoded blocks to 32 MiB
and output strips to 64 MiB. Use smaller tiles or request a narrower area if needed.

Flatten deep data first. Save DWAA or DWAB files with ZIP or PIZ before reading.
Writing OpenEXR files is unsupported.
