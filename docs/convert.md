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
| `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, or `tiff`, `cog`, `npy`, `ome-tiff`, `ome-zarr` for numbers. The command takes it from the output name. |
| `accept` | Instead of `format`: a list of formats the receiver takes. |
| `width`, `height` | Largest size, same shape. |
| `fit` | With both sides set: `inside` (default), `cover` cuts, `contain` pads, `fill` stretches. |
| `maxPixels` | Pixel limit. |
| `region` | `{ x, y, width, height }` in pixels of the upright picture. |
| `frame` | One frame of an animation or one page, from 0. |
| `background` | Fills transparent parts in every picture format, `contain` borders and missing samples. `#ffffff` is white. |
| `range`, `palette` | How [measured values](#measured-values) become colors. |
| `dataset`, `axes`, `at`, `kind`, `stored`, `channel`, `component` | Image, plane or value of a [file with several](#when-a-file-holds-several-images). |
| `quality` | 1 to 100. Default: 80 for JPEG and WebP, 72 for AVIF. |
| `lossless` | `true` keeps exact pixels in WebP or AVIF. PNG is always exact. |
| `maxBytes`, `maxBase64Bytes` | A limit for the file, or for its Base64 text. |
| `tolerantDecoding` | `'partial'` tries a damaged JPEG. In a shell add `--tolerant-decoding partial`. |

An animated GIF, WebP or PNG stays animated when `format` is `gif`, `webp`, `png` or `avif`.

## Measured values

Gray with more than 8 bits, maps, stacks and physical values are measured data. This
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

## Limit memory for one JPEG or PNG resize

In the development build, pass `maxManagedBytes` in the third argument. Use a positive
whole number of bytes. The limit applies to one call. In Node.js, this example checks
the space for a file sink and then writes the photo from the top of this page.

```js
import { FileSink } from 'purejsimage'
import { convert, explainConvert } from 'purejsimage/convert'

const recipe = { format: 'jpeg', width: 480, quality: 80 }
const maxManagedBytes = 8 * 1024 * 1024
const plan = await explainConvert('galaxy.jpg', recipe, { maxManagedBytes, destination: 'sink' })
console.log(plan.managedMemory)
if (plan.managedMemory?.status === 'fits') {
  const sink = new FileSink('small.jpg')
  const result = await convert('galaxy.jpg', recipe, { maxManagedBytes, sink })
  console.log(result.width, result.height, result.size)
}
```

Leave out `destination` to plan a collected result. Leave out `sink` to receive `result.bytes`.
Collection reserves space for the encoded chunks and a contiguous copy. A sink receives
the same file in chunks. Each write waits for the previous one.

| `managedMemory.status` | What happens when you pass the same limit to `convert` |
| --- | --- |
| `fits` | The upper bound in `requiredBytes` fits. A damaged file or a failed write can still stop the job. |
| `over` | The bound exceeds the limit. The error code is `LIMIT_EXCEEDED`. Check the sink plan before raising the limit. |
| `unknown` | Read `reason`. The error code is `UNSUPPORTED_OPERATION`. There is no `requiredBytes`. |

The plan reads headers without decoding pixels. The limit you pass to `explainConvert` is
for the proposed conversion. `convert` checks the actual input again. A tiny limit can
stop it before it reads the header. In that case the error gives the space needed for
inspection. Use `explainConvert` or `--explain` to get the full bound. When neither
destination fits, the error gives the minimum needed with a sink. The plan still
shows the bound for the requested destination. A refusal aborts the sink once without
writing. A later failure can leave a partial file. Discard it.

For JPEG to JPEG, the bound covers baseline and progressive input, ICC profiles,
EXIF turns and one resize. For PNG to PNG, try `{ format: 'png', width: 480 }`.
Use a smaller size with `inside` or `fill`. RGB, RGBA, palette and gray images with
up to 8 bits per sample qualify, including gray with alpha. Interlacing, animation,
embedded ICC profiles, 16-bit samples, rotation and a background give `unknown`.
The PNG bound needs runtime compression streams. If compressed output exceeds its reservation, check
`error.details.bytesWritten` and discard any partial file.

The bound includes file probes, read buffers, metadata, resize filters, rows,
encoder storage and collection. It leaves out memory inside compression streams, caller
input and source storage, bytes retained by the sink, JavaScript objects and code,
runtime internals and other calls. Leave room for these when setting a process limit.

Use a file, bytes or a source you provide. A URL adds an HTTP cache. A region,
other codecs, `accept` and recipes without a resize have no bound here.

Only JPEG has a bound with `maxBytes` or `maxBase64Bytes`. Set both dimensions and choose `cover`, `contain`
or `fill`. The search keeps the best file while it tries the next quality. Both files
count toward the budget even with a sink. Each trial decodes the photo again to save
space. The default `inside` fit can try smaller sizes with different buffers, so its
bound is unknown. A memory limit never changes quality or size to make the recipe fit.

### Which limit applies?

The defaults below apply to conversion unless another API is named. A MiB is 1,048,576 bytes.
The ordinary photo path reads its own headers. The read counters apply to inspection sessions.

| Option | Default | Who checks it and when |
| --- | --- | --- |
| `limits.maxInputBytes` | 256 MiB | The image codec checks the compressed file size when opening a photo. |
| `limits.maxPixels` | 268,435,456 pixels | The reader checks the canvas before resizing. |
| `limits.maxDecodedBytes` | 1 GiB | The reader checks decoded storage, including at least four bytes per canvas pixel for a photo. The JPEG decoder also checks coefficient storage. |
| `limits.maxWorkingBytes` | 512 MiB, at most 1 GiB | Inspection checks preview canvases and scientific display buffers. Streaming JPEG bypasses the canvas check for this limit. |
| `limits.maxMetadataBytes`, `limits.maxMetadataReads` | 64 MiB, 16,384 reads | Inspection counts bytes and requests across sources while reading metadata. |
| `limits.maxExecutionBytes`, `limits.maxExecutionReads` | 512 MiB, 65,536 reads | The measurement reader counts bytes and requests during numerical work. |
| `limits.maxIdentityBytes` | 512 MiB | The identity check counts bytes across resources in one complete hash pass. |
| `limits.maxPageSteps` | 600,000,000 steps | The PDF renderer counts work while drawing one page. |
| `maxManagedBytes` | Off | `convert` checks the managed buffers of one job before writing. |
| Recipe `maxPixels` | Off | The resize step limits output pixels. |
| Recipe `maxBytes` | Off | The encoder checks the finished file in bytes and can try other qualities or sizes. |
| Recipe `maxBase64Bytes` | Off | The encoder allows three file bytes per four whole Base64 characters. The tighter file limit wins. |
| [JPEG pass `maxWorkingBytes`](image-pipeline.md#limit-jpeg-working-memory) | Required by `encodeWithBudget`, optional for variants | The pipeline checks managed buffers for the JPEG pass after opening the source. |
| Variant `maxBatchBytes` | 64 MiB | Variants group outputs by area at four or more bytes per pixel. A larger output runs alone. |
| Simultaneous calls | No shared limit | The application chooses how many conversions to start together. Allow space for each. |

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

A file that fits comes back unchanged with an accepted format, one frame, upright pixels, no GPS
position and nothing to fill. Screenshots, where most pixels equal their left neighbour, become PNG or
lossless WebP. A photo becomes the first of JPEG, WebP and AVIF in the list. An animation gives its
first frame, unless `accept` has only one format.

## See what was lost

Each of `changes` has a `code` and a `message`. `report` is the same as text.

| Code | Meaning |
| --- | --- |
| `TURNED` | Stored on its side, or a map upside down. |
| `METADATA_DROPPED` | EXIF, a GPS position, a color profile or XMP. |
| `METADATA_NOT_CHECKED` | Not checked. |
| `ALPHA_FLATTENED` | Transparent parts were filled. |
| `VALUES_TO_COLORS` | Measured values became colors. |
| `PRECISION_REDUCED` | It has more bits per sample. |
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

Repeat the pixels and frames with `convert(file, result.recipe)`. `program` also works with [`run`](blocks.md#save-a-chain-and-run-it-again). The API and command omit `program`
for animations and unchanged files that cannot be encoded exactly. Use the recipe for the
original byte limit. Program output may differ in size.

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

A slide gives its scan. For other files `convert` asks. The error has a `code` that starts with
`CHOOSE_`, `choices` and `suggested`, a full recipe. `choose: 'suggested'` runs it.
For NumPy arrays, see [axes](block-reference.md#arrays-without-axis-names).

```js
import { convert } from 'purejsimage'

const error = await convert('raman.wdf', { format: 'png' }).catch((error) => error)
console.log(error.code, error.choices[0].axis, error.choices[0].length) // CHOOSE_PLANE shift 4
```

The CLI exits 2 for a choice or 1 for failure. Import `ChoiceError` and types from `purejsimage/convert`.

## Third argument

| Option | Use |
| --- | --- |
| `limits` | Refuse large files: `{ maxPixels: 40_000_000, maxInputBytes: 20_000_000 }`. The code is `LIMIT_EXCEEDED`. |
| `maxManagedBytes` | [Limit buffers for one JPEG or PNG resize](#limit-memory-for-one-jpeg-or-png-resize). |
| `destination` | In `explainConvert`, plan to collect bytes (`collect`) or write chunks (`sink`). |
| `signal` | An `AbortSignal` to stop the work. |
| `sink` | Write there and return no `bytes`, such as `new FileSink('out.webp')` from `purejsimage`. With `accept` or a size limit, the finished file is in memory first. |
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

Use it to filter, turn, draw or keep metadata. It has only the codecs that you pass.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
const photo = (await images.open('galaxy.jpg')).autoOrient()
await photo.resize({ width: 480 }).grayscale().sharpen().keepExif().jpeg().toFile('gray.jpg')

console.log((await (await images.open('gray.jpg')).metadata()).height) // 326
```

- Codecs: `jpegCodec` from `purejsimage/codecs/jpeg` and so on. `purejsimage/codecs/all` has all.
- Steps run in the order written: `crop()`, `rotate(90)`, `flip()`, `flop()`,
  `modulate()`, `blur()`, `composite()` for a watermark, `text()`.
- `resize({ width, height })` fills the box, cuts off the rest and enlarges small images, unlike
  `convert`. `withoutEnlargement: true` stops that.
- Write with `toFile()`, `toUint8Array()` or `toBlob()`.

[index.md](index.md#convert) lists the steps. The
[image pipeline guide](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md)
has examples.
