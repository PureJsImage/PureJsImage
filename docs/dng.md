---
unreleased: true
---

# Read a DNG photo

## Quick Answer

`convert`, `preview`, `openImage`, `locate` and `compare` use the picture by default.
Use `{ file, dataset: 0 }` for the sensor grid. `readPoint` and `extract` always read sensor
values. Check the report from `convert` or `openImage(file).pixels()` to see
whether the picture came from an embedded JPEG or from the raw samples. The camera can apply
a different tone curve, local contrast, color adjustments and even a monochrome effect to its
JPEG.

This experimental reader needs a version after 0.29.0. Run this example in Node.js from the
built repository with [the test image](../tests/fixtures/dng/sensor.dng).

```js
import { writeFile } from 'node:fs/promises'
import { convert, inspect, openImage } from 'purejsimage'
import { extract, readPoint } from 'purejsimage/inspect'

const file = 'tests/fixtures/dng/sensor.dng'
const info = await inspect(file)
console.log(info.dng?.pictures) // One 8 x 6 mosaic
const sample = await readPoint(file, { x: 2, y: 1 })
console.log(sample.value, sample.sampleType) // 1194 uint16
const pixels = await openImage({ file, dataset: 0 }).pixels()
console.log(pixels.data[1]) // 1041
const values = await extract(file, { region: { x: 1, y: 1, width: 2, height: 1 } })
await writeFile('samples.npy', values.npy)
const result = await convert(file, { format: 'webp' })
console.log(result.report)
await writeFile('picture.webp', result.bytes)
```

## Choose the picture

The default uses the largest single-strip JPEG preview with matching dimensions in its JPEG
header. Its aspect ratio must be within 1% of the default crop. It must cover the requested
size and give the same output dimensions. A region requires a preview the size of the crop.
A smaller preview can serve a thumbnail. These checks use dimensions. They cannot
tell whether the camera stored the right photo. If no preview qualifies, the reader
develops the raw image.

A smaller JPEG can still guide brightness. The reader orders the areas of a 16 by 16 grid
from dark to light in both pictures. If the orders agree closely, it adjusts exposure
by up to three stops. A crop, rotation, dark corners or strong local contrast can
make a preview of the same photo fail this check. In that case the reader keeps
the recorded exposure. The check costs an extra pass over the raw data.
The reader samples rows and keeps only the grid for the comparison.
It considers previews of at least 32 pixels on each side and
at most 2,097,152 pixels in all. Two different pictures with a similar pattern of
light and dark can pass this check. The report says when a preview is available to
guide brightness. It does not say whether the check passed or give the gain applied.
The reader prepares this message before it reads the pixels. It can calculate
the gain only after it has sampled both pictures.

To ignore previews across a series, use the raw reader. It uses the exposure
recorded in each file. For example, add this to the Node.js
example above.

```js
const raw = await convert(file, { format: 'png' }, { reader: 'purejsimage/codecs/dng-raw' })
console.log(raw.report) // Look for "Developed DNG"
await writeFile('developed.png', raw.bytes)
```

To ask for the largest usable JPEG even at a smaller size, use
`{ reader: 'purejsimage/codecs/dng-preview' }`. An error during JPEG decoding can still stop
conversion. Retry with the raw reader.

## Read the original values

The scientific reader is available separately as `dngReader` from
`purejsimage/scientific/readers/dng`. It exposes one dataset named `raw`. Coordinates start at
the top left of the stored sensor, before cropping, rotation, linearization or black subtraction.
Use `channel: 0`, `1` or `2` for the red, green or blue plane of a three-channel LinearRaw file.
Integer samples are uint16. Floating samples are float32.

`info.dng` in the example lists the pictures, including masks. The same
information is in dataset metadata under `purejsimage:dng`. The active area is
`[top, left, bottom, right]` with the bottom and right excluded. The crop uses sensor
coordinates. The CFA and black patterns repeat from the active area's origin in row order.
In an RGB Bayer pattern 0 is red, 1 is green and 2 is blue.

## How the picture is made

The reader applies the linearization table, repeating black levels, row and column offsets,
and white levels. It clips values to the black and white range before demosaicing. Bayer images use the 5 by 5 Malvar, He and Cutler filters. LinearRaw
images already contain one or three samples per pixel.

For color the reader uses AsShotNeutral. It estimates the color temperature from that neutral
and interpolates two calibrations in reciprocal temperature. It uses forward matrices when
present and adapts the white point to D65. It clips camera channels at the neutral white,
applies baseline exposure, clips linear sRGB to 0 through 1 and uses the standard sRGB transfer
curve. It applies the default crop and orientation. It skips camera look tables, local tone
mapping and custom profile curves. Underexposed scenes can look much darker than the preview.

The reader handles constant bad pixels and lists of single bad pixels, gain maps, polynomial
maps, radial shading correction and single-plane rectilinear warps. The report names skipped opcodes. A warp that needs
more than 24 MiB of rows stops conversion. So do gain maps and polynomials that visit each sample
more than eight times on average, lists of more than 64 opcodes and more than
a million bad pixels.

## Limits

Use classic TIFF DNG 1.x with one primary CFA or LinearRaw image. Development supports
the four rectangular 2 by 2 RGB Bayer patterns, monochrome LinearRaw and three-channel
LinearRaw. Color needs AsShotNeutral. Separate planes, interleaved rows and subtiles are unsupported.

The reader handles uncompressed samples, interleaved lossless JPEG, Deflate including the
floating point predictor, 8-bit baseline lossy JPEG and JPEG XL tiles that the built-in
decoder can return at their stored precision. Floating samples can be 16 or 32 bits.
A lossless JPEG strip keeps its encoded bytes and decodes in rows. Deflate, lossy JPEG
and JPEG XL need a decoded segment. The limits include 48 MiB per compressed segment,
24 MiB per output band and 131,072 segments. Reading one point in a long compressed strip
can require decoding the strip. The output image, orientation and resize can need more memory.

For CR2, NEF, ARW and other camera formats, export DNG or JPEG first.
