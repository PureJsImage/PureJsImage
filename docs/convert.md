# Convert, resize and shrink images

`convert` runs in Node.js and browsers. Save [the photo](https://purejsimage.com/assets/readme/hubble-galaxy.jpg) as `galaxy.jpg`.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'

const result = await convert('galaxy.jpg', { format: 'webp', width: 480 })
await writeFile('galaxy.webp', result.bytes)
console.log(result.mimeType, result.width, result.height) // image/webp 480 326
```

```sh
npx purejsimage convert galaxy.jpg small.webp --width 480 --max-bytes 12000
```

`width` sets the largest width. A small original stays small. `maxBytes` can shrink it further.
For an exact canvas, set both with `fit: 'contain'`.
Photos come out upright in sRGB. Encoding strips tags by default.

## Recipe

| Field | Meaning |
| --- | --- |
| `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, or `tiff`, `cog`, `npy`, `ome-tiff`, `ome-zarr` for numbers. CLI default is the extension. |
| `accept` | Several formats keep only frame 0. For animation use `format: 'webp'` with `maxBytes`. |
| `width`, `height` | Largest size, same shape. |
| `fit` | With both sides set, `inside` (default) fits the box, `cover` crops, `contain` pads and `fill` stretches. |
| `maxPixels` | Pixel limit. |
| `region` | `{ x, y, width, height }` in pixels of the upright picture. |
| `frame` | Frame or page, from 0. |
| `background` | Fill transparency, padding and gaps. Padding defaults to white (`#ffffff`). |
| `range`, `palette` | How [measured values](#measured-values) become colors. |
| `dataset`, `axes`, `at`, `kind`, `stored`, `channel`, `component` | [Select an image or plane](#when-a-file-holds-several-images). |
| `quality` | 1 to 100. Default: 80 for JPEG and WebP, 72 for AVIF. |
| `lossless` | `true` keeps exact pixels in WebP or AVIF. PNG is always exact. |
| `maxBytes`, `maxBase64Bytes` | Most file bytes or Base64 characters. |
| `tolerantDecoding` | `'partial'` tries a damaged JPEG. In a shell add `--tolerant-decoding partial`. |
| `metadata`, `color` | [Remove private tags or keep a profile](uploads.md#metadata-and-color). |

GIF, WebP, PNG and AVIF can keep animation. Use `frame: 0` for a still.

## Measured values

Measured data includes grayscale above 8 bits, maps and stacks. This
[Raman map](https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/scientific-containers/raman.wdf)
has four planes.

```js
import { convert } from 'purejsimage'

const plane = { at: { shift: 0 }, format: 'png', palette: 'viridis' }
console.log((await convert('raman.wdf', plane)).recipe.range) // [ 1, 6 ]
```

- `range`: black and white, else percentiles 1 and 99. DICOM uses
  its window or palette, except with `range: 'auto'`.
- `palette`: `grayscale`, `viridis`, `magma`, `inferno` or `plasma`.
- `tiff` and `cog` keep samples, map position and missing value. `cog` adds tiles and smaller
  copies. `npy` keeps only samples.
- Numbers with a scale and an offset become the values they mean. `stored: true` keeps them, and
  `tiff` and `cog` carry the rule.
- Missing samples are black or `background`. Averages skip them.
- Maps get north on top, except in `npy`. `region` counts from the first row of the file.

## Stacks

`ome-tiff` and `ome-zarr` keep every plane along time, channel and depth, with sample type,
pixel sizes and channel names. Other formats hold one plane.

```js
import { convert, folderSink } from 'purejsimage/convert'

const sink = folderSink('raman.ome.zarr')
const { report } = await convert('raman.wdf', { format: 'ome-zarr' }, { sink })
console.log(report.includes('4 planes')) // true
```

OME-Zarr 0.5 includes smaller levels. Without `sink` you get a ZIP. In browsers pass
an empty folder from `showDirectoryPicker()` to `folderSink`. CLI endings are `.ome.zarr`
for a folder, `.zarr.zip` for ZIP and `.ome.tif` for OME-TIFF.

## Stay under a size limit

```js
import { convert } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 8_000 })
console.log(small.size <= 8_000, small.recipe.quality) // true 63
```

Quality drops to 50 before shrinking. With `cover`, `contain` or `fill` it can drop to 1.

On `LIMIT_EXCEEDED`, check `error.details.limit`. For `maxBytes`, `smallest` gives
the smallest trial.

<a id="limit-memory-for-one-jpeg-resize"></a>
<a id="which-limit-applies"></a>

<a id="limit-memory-for-one-jpeg-or-png-resize"></a>

## Limit memory for JPEG, PNG and WebP

See [managed limits](image-memory.md#which-resizes-have-a-bound) and
[one-pass uploads](image-memory.md#stream-input).

## Send a picture to a service or a model

```js
import { convert } from 'purejsimage'

const { mimeType, unchanged } = await convert('galaxy.jpg', {
  accept: ['png', 'jpeg', 'webp'],
  width: 1568,
  height: 1568,
  maxBase64Bytes: 400_000,
})
console.log(mimeType, unchanged) // image/jpeg true
```

An accepted file can stay unchanged if it fits and meets the metadata and color policies.
Screenshots (most pixels match their left neighbour) use PNG or lossless WebP.
Photos use the first listed JPEG, WebP or AVIF.

## See what was lost

The short report can omit resizing, lossy encoding and a dropped film.
Use `describe` for [all reported changes](uploads.md#changes).

```js
import { convert } from 'purejsimage'

const copy = await convert('galaxy.jpg', { format: 'webp', width: 100 }, { describe: true })
console.log(copy.changes.map(c => c.message))
```

For `SOURCE_SHORTENED`, `exact` is false. Rows can be gray or wrong. Get a complete copy.

Run `convert(file, result.recipe)` for the same pixels, frames and byte limit.
[`run`](blocks.md#save-a-chain-and-run-it-again) accepts `program` but the file size can differ.
The API and CLI omit `program` for animations and unchanged files they cannot encode exactly.

## Several files from one photo

`convertMany` shares compatible decodes. [Plan the passes](image-memory.md#several-sizes-under-one-limit)
with `explainConvertMany`. Use `explainConvert` for one file.

```js
import { convertMany } from 'purejsimage'

const { small, square } = await convertMany('galaxy.jpg', {
  small: { format: 'webp', width: 400 },
  square: { format: 'jpeg', width: 200, height: 200, fit: 'cover' },
})
console.log(small.height, square.height) // 271 200
```

## When a file holds several images

In PDFs, `dataset` picks a figure from 0 and `page` a scan from 1. `inspect` lists them.
The command's `--page` draws any page. In code, [draw it first](pdf-pages.md).
For whole-slide files, `convert` selects the main scan.
A `CHOOSE_` error lists `choices`. `choose: 'suggested'` runs its `suggested` recipe.
For NumPy arrays, see [axes](block-reference.md#arrays-without-axis-names).

```js
import { convert } from 'purejsimage'

const error = await convert('raman.wdf', { format: 'png' }).catch((error) => error)
console.log(error.code, error.choices[0].axis, error.choices[0].length) // CHOOSE_PLANE shift 4
```

CLI exit codes are 2 for choices and 1 for errors.

## Third argument

Upload options, streams and shared limits need a version after 0.33.0.

| Option | Use |
| --- | --- |
| `limits` | Exceeding `{ maxPixels: 40_000_000, maxInputBytes: 20_000_000 }` gives `LIMIT_EXCEEDED`. |
| `maxManagedBytes` | [Bytes per call](image-memory.md). |
| `memoryBudget` | Share one `new MemoryBudget(bytes)` across calls. |
| `inputBytes` | Exact length of a baseline JPEG or WebP stream. Discard an aborted file. |
| `destination` | `explainConvert` only. `collect` (default) or `sink`. |
| `signal` | Your source and sink must obey this `AbortSignal`. |
| `sink` | `new FileSink('out.webp')` from `purejsimage` replaces `bytes`. `accept` and size limits buffer output. |
| `describe` | [Describe the source and losses](uploads.md#describe-the-file). |
| `verify` | [Check collected bytes](uploads.md#verify-the-result). CLI flag `--verify`. |
| `codecs` | Extra codecs, such as HEIC. |

A failed `close` calls `abort`.

HEIC is experimental and read only. Import `experimentalHeicCodec` from
`purejsimage/codecs/experimental/heic`. HEIC files often carry HEVC data, which patents may cover. The MIT license of this package grants no patent rights for it.
Users and distributors, including commercial services, must check their licensing obligations.

## In a browser

Save as `chat.js`. Add `<input type="file">` and `<img>` to the page.

```js
const input = document.querySelector('input')
const img = document.querySelector('img')
input.onchange = async () => {
  if (!input.files.length) return
  const { convert } = await import('purejsimage/convert')
  const { bytes, mimeType } = await convert(input.files[0],
    { format: 'webp', width: 1600, maxBytes: 500_000 })
  URL.revokeObjectURL(img.src)
  img.src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
}
```

```sh
npx esbuild chat.js --bundle --minify --splitting --format=esm --outdir=dist
```

Serve all of `dist`. Load `<script type="module" src="dist/chat.js"></script>`.
Vite, webpack and Next.js split by default. Without a build step, import
from `https://cdn.jsdelivr.net/npm/purejsimage`. Pin the version in production.

## SVG to PNG

```js
import { convert } from 'purejsimage/convert'
import { rasterizeSvg } from 'purejsimage/svg'

const svg = rasterizeSvg('<svg width="8" height="8"><circle cx="4" cy="4" r="3"/></svg>')
console.log((await convert(svg, { format: 'png' })).width) // 8
```

## Other steps: createImageLibrary

Filter, draw or keep metadata. Only the codecs you pass work.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
const photo = (await images.open('galaxy.jpg')).autoOrient()
await photo.resize({ width: 480 }).grayscale().sharpen().keepExif().jpeg().toFile('gray.jpg')

console.log((await (await images.open('gray.jpg')).metadata()).height) // 326
```

`resize({ width, height })` crops to fill. Set `withoutEnlargement: true` to avoid enlarging.
Center a smaller PNG on a clear canvas:
`images.create({ width: 256, height: 256 }).composite(bytes, { gravity: 'center' }).webp().toUint8Array()`.

[Steps](index.md#convert) and [optional WebAssembly](https://purejsimage.com/api/#wasm-acceleration).
