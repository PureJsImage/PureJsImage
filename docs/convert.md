# Convert, resize and shrink images

`convert` returns a file, its settings and any losses. It works in Node.js and browsers after
0.28.0. Older versions have `createImageLibrary`.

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

A photo is turned upright and changed to sRGB. Nothing is enlarged. EXIF, XMP and the color profile
are not copied, so the place where a photo was taken stays private.

It reads the image formats in [index.md](index.md#image-formats), and the FITS, GeoTIFF, NetCDF, microscope and
other files that [`inspect`](inspect.md) opens. A chain of [blocks](blocks.md) can also be the input.

## Recipe

| Field | Meaning |
| --- | --- |
| `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, or `tiff`, `cog`, `npy`, `ome-tiff`, `ome-zarr` for numbers. The command takes it from the output name. |
| `accept` | Instead of `format`: a list of formats the receiver takes. |
| `width`, `height` | The largest size. The shape stays the same. |
| `fit` | With both sides set: `inside` (default), `cover` cuts, `contain` pads, `fill` stretches. |
| `maxPixels` | The largest number of pixels. |
| `region` | `{ x, y, width, height }` in pixels of the upright picture. |
| `frame` | One frame of an animation or one page, from 0. |
| `background` | A color such as `#ffffff` for transparent parts in a JPEG, `contain` and missing samples. |
| `range`, `palette` | How [measured values](#measured-values) become colors. |
| `dataset`, `axes`, `at`, `kind`, `stored`, `channel`, `component` | Image, plane or value of a [file with several](#when-a-file-holds-several-images). |
| `quality` | 1 to 100. The default is 80 for JPEG and WebP and 72 for AVIF. |
| `lossless` | `true` keeps exact pixels in WebP or AVIF. PNG is always exact. |
| `maxBytes`, `maxBase64Bytes` | A limit for the file, or for its Base64 text. |

An animated GIF, WebP or PNG stays animated when `format` is `gif`, `webp`, `png` or `avif`.

## Measured values

Gray with more than 8 bits, maps, stacks and physical values are measured data. The
[Raman map](https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/scientific-containers/raman.wdf)
has four planes.

```js
import { convert } from 'purejsimage'

const plane = { at: { shift: 0 }, format: 'png', palette: 'viridis' }
console.log((await convert('raman.wdf', plane)).recipe.range) // [ 1, 6 ]
```

- `range`: the values of black and white. The default is the 1st and 99th percentile.
- `palette`: `grayscale`, `viridis`, `magma`, `inferno` or `plasma`.
- `tiff` and `cog` keep the samples, the place on a map and the missing value. `cog` adds tiles and
  smaller copies for the web. `npy` keeps only the samples.
- Numbers with a scale and an offset become the values that they mean. `stored: true` keeps them,
  and `tiff` and `cog` then carry the rule.
- Missing samples are black or `background`, and left out of averages.
- Maps get north at the top, except in `npy`. `region` counts from the first row of the file.

## Stacks

`ome-tiff` and `ome-zarr` keep every plane along time, channel and depth, with the sample type, the
pixel sizes and the channel names. Other formats hold one plane.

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

Quality drops to 50 before shrinking. With `cover`, `contain` or `fill`, size stays fixed and
quality can drop to 1. If nothing fits, the error gives the smallest size tried.

## Send a picture to a service or a model

Say what the receiver takes. The numbers belong to that service, so look them up.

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

A file that already fits comes back unchanged. For that it needs an accepted format, one frame,
upright pixels and no GPS position. Otherwise the pixels decide. Screenshots, where most pixels
equal their left neighbour, become PNG or lossless WebP. A photo becomes the first of JPEG, WebP and
AVIF in the list. An animation gives its first frame, unless `accept` has only one format.

## See what was lost

`changes` has a `code` and a `message` for each loss. `report` is the same as text.

| Code | Meaning |
| --- | --- |
| `TURNED` | The picture was stored on its side, or a map upside down. |
| `METADATA_DROPPED` | EXIF, a GPS position, a color profile or XMP. |
| `METADATA_NOT_CHECKED` | Not checked for them. |
| `ALPHA_FLATTENED` | Transparent parts were filled. |
| `VALUES_TO_COLORS` | Measured values became colors. |
| `PRECISION_REDUCED` | The file has more bits for each sample. |
| `LEVEL_USED` | Made from a smaller copy. |
| `FRAMES_DROPPED`, `DATASETS_DROPPED`, `PLANES_DROPPED` | The file has more. |
| `PARTS_NOT_DRAWN` | PSD effects or inks are missing. |
| `PICTURES_DROPPED` | A gain map, second picture or more icon sizes. |
| `UNITS_DROPPED` | Units were lost. |
| `MISSING_SAMPLES` | Missing samples became colors. |
| `QUALITY_CHOSEN` | A size limit lowered the quality or the size. |
| `POSITION_DROPPED` | It has a place on a map. |
| `BLANK_OUTPUT` | Every pixel is the same or transparent. |

HEIC gives no `PICTURES_DROPPED`.

Repeat the pixels and frames with `convert(file, result.recipe)`. If present, `program` also
works with [`run`](blocks.md#save-a-chain-and-run-it-again). The API and command omit `program`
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

For a PDF, use `page` for a scan or `dataset` for a figure. `inspect` lists them.
Check `datasets[].pdf.mask` before exporting a logo. A figure with a soft mask can
come out on white even in a PNG. The PDF reader applies the mask before conversion,
so `changes` can be empty. Keep the PDF if you need the original transparency.

A slide gives its scan. For other files `convert` asks. The error has a `code` that starts with
`CHOOSE_`, `choices` and `suggested`, a full recipe. `choose: 'suggested'` runs it.
For NumPy arrays, see [axes](block-reference.md#arrays-without-axis-names).

```js
import { convert } from 'purejsimage'

const error = await convert('raman.wdf', { format: 'png' }).catch((error) => error)
console.log(error.code, error.choices[0].axis, error.choices[0].length) // CHOOSE_PLANE shift 4
```

The command prints the same facts. Its exit code is 2, or 1 for a failure. The class
`ChoiceError` and all types come from `purejsimage/convert`.

## Third argument

| Option | Use |
| --- | --- |
| `limits` | Refuse large files: `{ maxPixels: 40_000_000, maxInputBytes: 20_000_000 }`. The error code is `LIMIT_EXCEEDED`. |
| `signal` | An `AbortSignal` that stops the work. |
| `sink` | Write there and return no `bytes`, such as `new FileSink('out.webp')` from `purejsimage`. With `accept` or a size limit, the finished file is in memory first. |
| `codecs` | Extra codecs, such as HEIC. |

HEIC is experimental and read only. Import `experimentalHeicCodec` from
`purejsimage/codecs/experimental/heic`. HEIC files often carry HEVC video data, which may be covered
by patents. The MIT license of this package grants no patent rights for it.

## In a browser

The input is a `File`, `Blob`, `Uint8Array` or `URL`. No build step is needed:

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

Use it to filter, turn, draw or keep metadata. It contains only the codecs that you pass.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
const photo = (await images.open('galaxy.jpg')).autoOrient()
await photo.resize({ width: 480 }).grayscale().sharpen().keepExif().jpeg().toFile('gray.jpg')

console.log((await (await images.open('gray.jpg')).metadata()).height) // 326
```

- Codecs: `jpegCodec` from `purejsimage/codecs/jpeg` and so on. `purejsimage/codecs/all` has all.
- Steps run in the order in which they are written: `crop()`, `rotate(90)`, `flip()`, `flop()`,
  `modulate()`, `blur()`, `composite()` for a watermark, `text()`.
- `resize({ width, height })` fills the box, cuts off the rest and enlarges small images, unlike
  `convert`. `withoutEnlargement: true` stops that.
- `toFile()`, `toUint8Array()` and `toBlob()` write the result.

[index.md](index.md#convert) lists the steps. The
[image pipeline guide](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md)
has an example for each one.
