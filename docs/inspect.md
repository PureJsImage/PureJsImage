# Find out what a file is and read its values

`inspect` names the format and size of any supported image or scientific file. `preview` makes a
picture of it. `readPoint` and `extract` return original values. The file is never changed or
uploaded.

```js
import { writeFile } from 'node:fs/promises'
import { extract, inspect, preview, readPoint } from 'purejsimage/inspect'

const info = await inspect('hela-z.gsf')
console.log(info.status, info.format) // open Gwyddion Simple Field
const [surface] = info.datasets
console.log(surface.width, surface.height, surface.operations.join(' ')) // 300 300 preview point extract

const picture = await preview('hela-z.gsf', { width: 300, palette: 'viridis' })
await writeFile('surface.png', picture.bytes)

const { value, unit, valid } = await readPoint('hela-z.gsf', { x: 144, y: 81 })
console.log(value, unit, valid) // 0.0000013661323237101897 m true

const { npy } = await extract('hela-z.gsf', { region: { x: 143, y: 81, width: 3, height: 2 } })
await writeFile('heights.npy', npy)
```

The sample is a [height map of a HeLa cell](https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf)
in metres. `purejsimage` itself also exports `inspect`, for code that needs nothing else.

A photo has its size in `image`:

```js
import { inspect } from 'purejsimage'

const { status, format, image } = await inspect('galaxy.jpg')
console.log(status, format, image.width, image.height) // open JPEG 696 472
```

These calls need version 0.29.0 or newer.

## Read a PSD layer on its own

A [PSD layer](psd.md#layers) keeps its pixel transparency and its enabled mask. The layer
opacity and fill opacity describe how Photoshop blends it into the picture. Reading a layer
alone leaves both settings out. For the finished picture, omit `dataset`.

Run this in Node.js from the built checkout. It needs a version after 0.29.0.

```js
import { convert, inspect } from 'purejsimage'

const file = 'tests/fixtures/psd/layer-name-emoji.psd'
const [layer] = (await inspect(file)).layers.items
const png = await convert(file, { format: 'png', dataset: layer.dataset })
console.log(layer.opacity, png.width, png.height) // 0.5 4 4
console.log(png.report) // Lists the opacity left out of the PNG.
```

## Inputs

| Where | Accepted |
| --- | --- |
| Node.js | A path, `Uint8Array`, `Blob`, or a `URL` object |
| Browser | A `File`, `Blob`, `Uint8Array`, or a `URL` object |

- A string is always a path. `inspect(new URL('https://...'))` reads a file from a server that
  supports byte ranges. A browser also needs permission from that server (CORS).
- Some formats use two files, such as an ENVI header with its data. In Node.js the second file is
  found next to the first. In a browser, `companions: [file]` supplies it.
- A `Uint8Array` has no name. `name: 'scan.hdr'` helps when the format depends on the name.

## The report from inspect

If a path does not exist, `inspect` throws an `ImageError`. Otherwise check `status`.

| `status` | Meaning |
| --- | --- |
| `open` | The header was read. `datasets[].operations` lists what works on each dataset. |
| `partial` | Some datasets are available. `message` gives the reason for the rest. |
| `missing-companion` | A second file is needed. `required` names it when it is known. |
| `ambiguous` | A choice is needed: a reader, a dataset or a plane. |
| `unsupported`, `recognized` | No reader opened the file, or the format has a name but no reader here. |
| `malformed`, `unreadable`, `limit-exceeded` | `message` gives the cause. |

| Field | Content |
| --- | --- |
| `format`, `reader.id` | The format in words and the reader that opened it |
| `image` | Width, height, displayed size, bit depth and alpha of an ordinary image |
| `datasets` | Size, axes with units, sample type, channels and `operations`, up to eight per call |
| `datasetCount`, `nextDataset` | The total, and the `dataset` to give for the next page |
| `layers` | The layers of a PSD: name, kind, place, and the `dataset` that opens each |

An `open` status covers the header only. Damaged pixel data shows up when it is read.

The report leaves out names that the file gives to its channels, because they can identify people.
`extract` returns them in `sidecar`, as `source.datasetId` and `components[].name`.

## List every figure in a PDF

Use each entry's `index` and `pdf.page`. Pages start at 1.
If `nextDataset` is 8, run `npx purejsimage inspect paper.pdf --dataset 8`.
Repeat until there is no `nextDataset`.

## Choose a plane

Every call after `inspect` works on one plane of one dataset.

| Option | Meaning |
| --- | --- |
| `dataset` | The zero-based `index` of the dataset in the file |
| `page` | A scanned PDF page, from 1. The others count from 0. |
| `channel` | A spectral band or stored channel. OpenEXR also takes a name. |
| `component` | A value of each pixel, such as 0 for red |
| `at` | Index on any other axis, such as `{ z: 3 }` |
| `frame` | Frame of an animation or time series, or a TIFF page |
| `axes` | The two axes to show, such as `['x', 'z']` |
| `level` | A smaller stored copy of a large image. 0 is full size. |
| `reader` | A reader id, when the choice must not be automatic |

A file with a choice that has no safe default throws an `InspectionError`. The message lists the
valid values.

```js
import { readPoint } from 'purejsimage/inspect'

const failure = await readPoint('raman.wdf', { x: 1, y: 1 }).catch((error) => error)
console.log(failure.message) // Set "at.shift" to an index from 0 through 3.

const point = await readPoint('raman.wdf', { x: 1, y: 1, at: { shift: 2 } })
console.log(point.value, point.unit) // 25 counts
console.log(point.selection.fixed[0].coordinate) // 575
```

`selection.defaults` in each result lists the choices that were made for the caller.

## preview

`preview(file, options)` returns `bytes`, `mimeType`, `width`, `height` and `display`.

| Option | Default | Meaning |
| --- | --- | --- |
| `width`, `height` | 512 | The box to fit in, up to 4,096. A small image is not enlarged. |
| `format`, `quality` | `png` | `jpeg` for photos |
| `region` | All | `{ x, y, width, height }` in pixels of the chosen `level` (full size by default) |
| `palette` | `grayscale` | `viridis`, `magma` and others, for one measured value per pixel |
| `range` | Percentiles 1 and 99 | `[low, high]` for black and white, in the unit of the data |
| `contactSheet` | Off | `true` or `{ axis: 'z', count: 9 }` for several planes in one picture |

For a CT slice, give the window in Hounsfield units. `preview` applies the slope and intercept of the
file:

```js
import { writeFile } from 'node:fs/promises'
import { preview, readPoint } from 'purejsimage/inspect'

const bone = await readPoint('ct-phantom.dcm', { x: 84, y: 64 })
console.log(bone.value, bone.described, bone.conversion.unit) // 2024 1000 HU

const tissue = await preview('ct-phantom.dcm', { range: [-160, 240] })
await writeFile('slice.png', tissue.bytes)
```

The [sample slice](https://purejsimage.com/demo-data/scientific/ct-phantom.dcm) is computed and holds no
patient data. PureJsImage is not validated for diagnostic use.

`display` records the range and the palette that were used. Its colors are not measurements.

## readPoint and extract

- `readPoint(file, { x, y })` returns `value`, `unit`, `valid` and `position`. When the file stores
  counts, `described` is the value they stand for, by the rule in `conversion`. A point with
  `valid: false` is missing. 64-bit integers and non-finite values are strings.
- `extract(file, { region })` returns `npy`, `sidecar`, `sampleType` and `unit`. `npy` holds a
  NumPy file with little-endian samples and the shape `[height, width]`, or
  `[height, width, components]`. `sidecar` is JSON text with the axes, units and source.
- `extract` writes no file. One call covers up to 64 MiB.
- For numbers in JavaScript, use `openImage(file, { channel, at }).pixels()`. It gives a typed array.
  See [results](blocks.md#results).
- Photos have `preview` only. For their pixels, use [`toRaw()`](index.md#convert) or
  [`pixels()`](blocks.md#results).

```py
import numpy
heights = numpy.load("heights.npy")  # float32, shape (2, 3)
```

## Many reads of one file

`openInspection` keeps the header in memory between calls. It has `preview`, `readPoint` and
`extract`, with the options above. A `page` or `dataset` passed to `openInspection` applies to each
read. Pass either to a read to choose another picture for that call.

```js
import { openInspection } from 'purejsimage/inspect'

const surface = await openInspection('hela-z.gsf')
const a = await surface.readPoint({ x: 144, y: 81 })
const b = await surface.readPoint({ x: 81, y: 144 })
await surface.close()
console.log(((a.value - b.value) * 1e9).toFixed(2), 'nm') // 7.81 nm
```

## Folders

`scan(files)` groups files that belong together and lists what each group is. `scanDirectory(path)`
does the same for a folder in Node.js.

```js
import { scanDirectory } from 'purejsimage/inspect'

const { summary, entries } = await scanDirectory('scans')
console.log(summary.files, summary.open) // 2 2
for (const { primary, format } of entries) console.log(primary, format)
```

## Command line

Each command prints one JSON object. Exit code 0 means success. Code 1 means the command
failed. Code 2 means you need to read the report. Check `status` and `message` for a choice,
a missing companion or a problem with the file.

```sh
npx purejsimage inspect hela-z.gsf
npx purejsimage preview hela-z.gsf --palette magma --output magma.png
npx purejsimage extract hela-z.gsf --point 144,81
npx purejsimage extract hela-z.gsf --region 143,81,3,2 --output crop.npy
npx purejsimage extract raman.wdf --at shift=2 --point 1,1
```

`npx purejsimage extract --help` lists the options of a command. An output file must not exist yet.

## In a browser

The same import works in a browser bundle. `preview` returns bytes for an `<img>`.

```js
import { inspect, preview } from 'purejsimage/inspect'

const picker = document.querySelector('input[type=file]')
picker.onchange = async () => {
  const [file] = picker.files
  const { status, message } = await inspect(file)
  if (status !== 'open') return console.log(message)
  const { bytes, mimeType } = await preview(file, { width: 480 })
  document.querySelector('img').src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
}
```

## Limits

`limits` in the options lowers or raises what one call may use. A service that takes uploads can set
`{ maxPixels: 12_000_000, maxInputBytes: 16_777_216 }`. The error or `message` names the limit that
was reached.

| Limit | Default |
| --- | --- |
| `maxInputBytes` | 256 MiB for ordinary images. Large scientific files are read in parts. |
| `maxPixels`, `maxDecodedBytes` | 268,435,456 pixels, 1 GiB |
| `maxWorkingBytes` | 512 MiB, up to 1 GiB |

The [full inspector guide](https://purejsimage.com/docs/image-inspector/) has more samples, all
limits and notes on single formats.
