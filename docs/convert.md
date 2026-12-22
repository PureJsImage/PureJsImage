# Convert, resize and shrink images

`convert` takes a file and a recipe. It returns the new file, the settings that were used and a list
of what the new file no longer holds. The same call works in Node.js and in browsers. It needs a
version after 0.28.0. `createImageLibrary`, at the end of this page, is also in older versions.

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
are not copied, so the place where a photo was taken stays private. The input file is never changed.

It reads JPEG, PNG, WebP, AVIF, GIF, BMP, TIFF, JPEG XL and the other image formats in
[index.md](index.md), and the FITS, GeoTIFF, NetCDF, microscope and other files that
[`inspect`](inspect.md) opens. A chain of [blocks](blocks.md) can also be the input.

## Recipe

| Field | Meaning |
| --- | --- |
| `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, or `tiff`, `cog`, `npy` for numbers. The command takes it from the output name. |
| `accept` | Instead of `format`: a list of formats that the receiver takes. |
| `width`, `height` | The largest size. The shape stays the same. |
| `fit` | With both sides set: `inside` (default), `cover` cuts, `contain` pads, `fill` stretches. |
| `maxPixels` | The largest number of pixels. |
| `region` | `{ x, y, width, height }` in pixels of the upright picture. |
| `frame` | One frame of an animation or one page, from 0. |
| `background` | A color such as `#ffffff` for transparent parts in a JPEG, `contain` and missing samples. |
| `range`, `palette` | How [measured values](#measured-values) become colors. |
| `dataset`, `axes`, `at`, `channel`, `component` | Image, plane or value of a [file with several](#when-a-file-holds-several-images). |
| `quality` | 1 to 100. The default is 80 for JPEG and WebP and 72 for AVIF. |
| `lossless` | `true` keeps exact pixels in WebP or AVIF. PNG is always exact. |
| `maxBytes`, `maxBase64Bytes` | A limit for the file, or for its Base64 text. |

A wrong field name gives an error that names the right one. An animated GIF, WebP or PNG stays
animated when `format` is `gif`, `webp`, `png` or `avif`.

## Measured values

Gray with more than 8 bits, maps, stacks and physical values are measured data. The
[Raman map](https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/scientific-containers/raman.wdf)
has four planes.

```js
import { convert } from 'purejsimage'

const plane = { at: { shift: 0 }, format: 'png', palette: 'viridis' }
console.log((await convert('raman.wdf', plane)).recipe.range) // [ 1, 6 ]
```

- `range`: the values that become black and white. The default is the 1st and 99th percentile.
- `palette`: `grayscale`, `viridis`, `magma`, `inferno` or `plasma`.
- `tiff` and `cog` keep the samples, the place on a map and the missing value. `cog` adds tiles and
  smaller copies for the web. `npy` keeps only the samples.
- Missing samples are black or `background`, and left out of averages.
- Maps get north at the top, except in `npy`. `region` counts from the first row of the file.

## Stay under a size limit

```js
import { convert } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 8_000 })
console.log(small.size <= 8_000, small.recipe.quality) // true 63
console.log(small.changes[0].message) // Quality 63 to stay within 8,000 bytes.
```

A limit is never passed. The quality goes down to 50 first, then the picture gets smaller. With
`cover`, `contain` or `fill` the size stays, and the quality can go down to 1. When nothing fits,
the error names the smallest file that was reached.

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
upright pixels and no GPS position. Otherwise the pixels decide. When more than half of them
equal their left neighbour, as in most screenshots, PNG and lossless WebP come first. A photo becomes
the first of JPEG, WebP and AVIF in the list. An animation gives its first frame, unless `accept`
has only one format.

## See what was lost

`changes` has a `code` and a `message` for each loss. `report` holds the same facts as text.

| Code | Meaning |
| --- | --- |
| `TURNED` | The file stores the picture on its side, or a map upside down. |
| `METADATA_DROPPED` | The file held EXIF, a GPS position, a color profile or XMP. |
| `METADATA_NOT_CHECKED` | This format was not checked for them. |
| `ALPHA_FLATTENED` | Transparent parts were filled. |
| `FRAMES_DROPPED` | The file has more frames than the output. |
| `VALUES_TO_COLORS` | Measured values became colors. |
| `PRECISION_REDUCED` | The file has more bits for each sample. |
| `LEVEL_USED` | Made from a smaller copy in the file. |
| `DATASETS_DROPPED`, `PLANES_DROPPED` | The file has more images or planes. |
| `PICTURES_DROPPED` | A JPEG, AVIF or JPEG XL file has a gain map or a second picture, or an icon has more sizes. |
| `UNITS_DROPPED` | Units or missing samples were left out. |
| `QUALITY_CHOSEN` | A size limit lowered the quality or the size. |
| `POSITION_DROPPED` | The file has a place on a map. |
| `BLANK_OUTPUT` | Every pixel is the same or transparent. |

The gain map, depth map and other extra pictures of a HEIC file are left out without a code.

`recipe` holds every setting that was used. Run it on the same file, version and runtime to get the
same picture again. JPEG, WebP, AVIF and GIF files are then the same byte for byte. A PNG holds the
same pixels, but its size can differ by a few bytes.

## Several files from one photo

`convertMany` decodes the photo once. `explainConvert` tells the size, the losses and the memory
of one recipe without decoding pixels.

```js
import { convertMany, explainConvert } from 'purejsimage'

const { small, square } = await convertMany('galaxy.jpg', {
  small: { format: 'webp', width: 400 },
  square: { format: 'jpeg', width: 200, height: 200, fit: 'cover' },
})
console.log(small.height, square.height) // 271 200

const plan = await explainConvert('galaxy.jpg', { format: 'avif', width: 400 })
console.log(plan.width, plan.height) // 400 271
```

## When a file holds several images

A slide gives its scan and not the picture of its label. Otherwise `convert` does not guess. The error has a `code` that starts with `CHOOSE_`, the possible `choices`
and `suggested`, a full recipe. Set `choose: 'suggested'` to take the suggestion at once.

```js
import { convert } from 'purejsimage'

const error = await convert('raman.wdf', { format: 'png' }).catch((error) => error)
console.log(error.code, error.choices[0].axis, error.choices[0].length) // CHOOSE_PLANE shift 4
```

The command prints the same facts and ends with exit code 2. Exit code 1 is a failure. The class
`ChoiceError` and all types come from `purejsimage/convert`.

## Third argument

| Option | Use |
| --- | --- |
| `limits` | Refuse files that need too much memory: `{ maxPixels: 40_000_000, maxInputBytes: 20_000_000 }`. The error code is `LIMIT_EXCEEDED`. |
| `signal` | An `AbortSignal` that stops the work. |
| `sink` | Write there and return no `bytes`, for example `new FileSink('out.webp')` from `purejsimage`. With `accept` or a size limit, the finished file is in memory first. |
| `codecs` | Extra codecs, such as HEIC. |

HEIC is experimental and read only. Import `experimentalHeicCodec` from
`purejsimage/codecs/experimental/heic`. HEIC files often carry HEVC video data, which may be covered
by patents. The MIT license of this package grants no patent rights for it.

## In a browser

The input is a `File`, `Blob`, `Uint8Array` or `URL`. This page needs no build step:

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

`https://unpkg.com/purejsimage` works too. A site in use is safer with a fixed version in the
address, such as `purejsimage@1.2.3`. With a bundler, import from `purejsimage`.

## Other steps: createImageLibrary

Use it to filter, turn, draw or keep metadata. It contains only the codecs that you pass, which
keeps browser bundles small.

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
- `resize({ width, height })` fills the box and cuts off the rest, unlike `convert`. It enlarges
  small images unless you add `withoutEnlargement: true`.
- `toFile()`, `toUint8Array()` and `toBlob()` write the result. `toRaw({ format: 'rgba8' })` gives
  pixels.

- `encodeToSize` and `variants` do the work of `maxBytes` and `convertMany` for these images.

[index.md](index.md) lists every step and option. The
[image pipeline guide](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md)
has an example for each one.
