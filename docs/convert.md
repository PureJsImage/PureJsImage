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

Photos come out upright in sRGB without enlargement. Encoding drops EXIF, XMP and color profiles.
Use [images](index.md#image-formats), [scientific files](inspect.md) or [blocks](blocks.md).

## Recipe

| Field | Meaning |
| --- | --- |
| `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, or `tiff`, `cog`, `npy`, `ome-tiff`, `ome-zarr` for numbers. The CLI uses the output extension. |
| `accept` | List accepted formats in place of `format`. |
| `width`, `height` | Largest size, same shape. |
| `fit` | With both sides set, `inside` (default) fits the box, `cover` crops, `contain` pads and `fill` stretches. |
| `maxPixels` | Pixel limit. |
| `region` | `{ x, y, width, height }` in pixels of the upright picture. |
| `frame` | Frame or page, from 0. |
| `background` | Fill transparency, `contain` borders and missing samples. White is `#ffffff`. |
| `range`, `palette` | How [measured values](#measured-values) become colors. |
| `dataset`, `axes`, `at`, `kind`, `stored`, `channel`, `component` | [Select an image or plane](#when-a-file-holds-several-images). |
| `quality` | 1 to 100. Default: 80 for JPEG and WebP, 72 for AVIF. |
| `lossless` | `true` keeps exact pixels in WebP or AVIF. PNG is always exact. |
| `maxBytes`, `maxBase64Bytes` | Cap file or Base64 bytes. |
| `tolerantDecoding` | `'partial'` tries a damaged JPEG. In a shell add `--tolerant-decoding partial`. |

GIF, WebP and PNG keep animation when saved as GIF, WebP, PNG or AVIF.

## Measured values

Measured data includes grayscale above 8 bits, maps and stacks. This
[Raman map](https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/scientific-containers/raman.wdf)
has four planes.

```js
import { convert } from 'purejsimage'

const plane = { at: { shift: 0 }, format: 'png', palette: 'viridis' }
console.log((await convert('raman.wdf', plane)).recipe.range) // [ 1, 6 ]
```

- `range`: black and white, else percentiles 1 and 99. With version 0.31.0 or newer, DICOM uses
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

OME-Zarr 0.5 also holds smaller levels. Without `sink` you get one ZIP file. In a browser, give
`folderSink` an empty folder from `showDirectoryPicker()`. The command writes a folder for
`out.ome.zarr`, a ZIP for `out.zarr.zip` and OME-TIFF for `out.ome.tif`.

## Stay under a size limit

```js
import { convert } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 8_000 })
console.log(small.size <= 8_000, small.recipe.quality) // true 63
```

Quality drops to 50 before shrinking. `cover`, `contain` and `fill` keep the size, and quality can
drop to 1. If nothing fits, the error gives the smallest size.

<a id="limit-memory-for-one-jpeg-resize"></a>
<a id="which-limit-applies"></a>

## Limit memory for one JPEG or PNG resize

Pass `maxManagedBytes` to `convert` from `purejsimage/convert` to limit buffers per call.
This needs a version after 0.32.0. See [which limit applies](image-memory.md#which-limit-applies).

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

A file that fits comes back unchanged if its format is accepted, it has one upright frame,
no GPS position and nothing to fill.
Screenshots (most pixels match their left neighbour) become PNG or lossless WebP. Photos use
the first listed JPEG, WebP or AVIF. Multiple accepted formats keep only the first frame.

## See what was lost

Each entry in `changes` has a `code` and a `message`. Read `report` for plain text.

| Code | Meaning |
| --- | --- |
| `TURNED` | Sideways photo or upside-down map. |
| `METADATA_DROPPED` | EXIF, a GPS position, a color profile or XMP. |
| `METADATA_NOT_CHECKED` | Not checked. |
| `ALPHA_FLATTENED` | Transparent parts were filled. |
| `VALUES_TO_COLORS` | Measured values became colors. |
| `PRECISION_REDUCED` | The output has fewer bits per sample. |
| `LEVEL_USED` | Made from a smaller copy. |
| `FRAMES_DROPPED`, `DATASETS_DROPPED`, `PLANES_DROPPED` | The file has more. |
| `PARTS_NOT_DRAWN` | PSD effects or inks are missing. |
| `PICTURES_DROPPED` | A gain map, second picture or icon size. |
| `UNITS_DROPPED` | Units were lost. |
| `MISSING_SAMPLES` | Missing samples became colors. |
| `QUALITY_CHOSEN` | A size limit lowered quality or size. |
| `POSITION_DROPPED` | It has a map position. |
| `SOURCE_SHORTENED` | A JPEG or lossless DICOM lost data. `exact` is `false`, and rows can be gray or wrong. Get a complete copy. |
| `BLANK_OUTPUT` | All pixels are equal or transparent. |

HEIC gives no `PICTURES_DROPPED`.

Run `convert(file, result.recipe)` for the same pixels, frames and byte limit.
[`run`](blocks.md#save-a-chain-and-run-it-again) accepts `program` but the file size can differ.
The API and CLI omit `program` for animations and unchanged files they cannot encode exactly.

## Several files from one photo

`convertMany` decodes the photo once, or twice when a PNG keeps more than 8 bits.
`explainConvert` tells the size, losses and memory of one recipe without decoding pixels.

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
PNG and WebP keep transparency. JPEG fills with white.
PNG on white needs 0.30.0.

```sh
npx purejsimage convert logo.png white.png --background=#ffffff
```

For a whole-slide image, `convert` selects the main scan.
If you need to choose, a `CHOOSE_` error lists `choices` and a `suggested` recipe.
`choose: 'suggested'` runs it.
For NumPy arrays, see [axes](block-reference.md#arrays-without-axis-names).

```js
import { convert } from 'purejsimage'

const error = await convert('raman.wdf', { format: 'png' }).catch((error) => error)
console.log(error.code, error.choices[0].axis, error.choices[0].length) // CHOOSE_PLANE shift 4
```

The CLI exits 2 for choices, 1 for errors. Import `ChoiceError` from `purejsimage/convert`.

## Third argument

| Option | Use |
| --- | --- |
| `limits` | Exceeding `{ maxPixels: 40_000_000, maxInputBytes: 20_000_000 }` gives `LIMIT_EXCEEDED`. |
| `maxManagedBytes` | [Bytes per call](image-memory.md). |
| `destination` | `explainConvert` only. `collect` (default) or `sink`. |
| `signal` | Cancel with an `AbortSignal`. Your own source or sink must react to it too. |
| `sink` | `new FileSink('out.webp')` from `purejsimage` replaces returned `bytes`. With `accept` or a size limit the file stays in memory first. |
| `codecs` | Extra codecs, such as HEIC. |

HEIC is experimental and read only. Import `experimentalHeicCodec` from
`purejsimage/codecs/experimental/heic`. HEIC files often carry HEVC data, which patents may cover. The MIT license of this package grants no patent rights for it.

## In a browser

Pass a `File`, `Blob`, `Uint8Array` or `URL`:

```html
<!doctype html>
<input type="file" accept="image/*">
<img alt="">
<script type="module">
  import { convert } from 'https://cdn.jsdelivr.net/npm/purejsimage'

  document.querySelector('input').onchange = async ({ target }) => {
    const { bytes, mimeType } = await convert(target.files[0], { format: 'webp', width: 480 })
    document.querySelector('img').src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
  }
</script>
```

Pin the version in production. With a bundler, import from `purejsimage`.

## Other steps: createImageLibrary

Filter, draw or keep metadata. Only the codecs you pass are available.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
const photo = (await images.open('galaxy.jpg')).autoOrient()
await photo.resize({ width: 480 }).grayscale().sharpen().keepExif().jpeg().toFile('gray.jpg')

console.log((await (await images.open('gray.jpg')).metadata()).height) // 326
```

- `jpegCodec` comes from `purejsimage/codecs/jpeg`. See `purejsimage/codecs/all`.
- Steps run in order. Try `crop()`, `rotate(90)` and `blur()`.
- `resize({ width, height })` fills the box, cuts off the rest and enlarges small images, unlike
  `convert`. `withoutEnlargement: true` stops that.
- Use `toFile()`, `toUint8Array()` or `toBlob()`.

[Steps](index.md#convert) and [examples](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md).
