# Convert, resize and crop images

`createImageLibrary` opens photos and other ordinary images, changes them and writes a new file.
Common JPEG and PNG resizes keep only a band of rows in memory, not the whole picture.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = await images.open('galaxy.jpg')
const { width, height, format } = await photo.metadata()
console.log(width, height, format) // 696 472 jpeg

await photo.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .webp({ quality: 82 })
  .toFile('thumb.webp')

console.log((await (await images.open('thumb.webp')).metadata()).height) // 326
```

`open` returns a promise. Each later step returns a new image and reads no pixels until the result
is written, so `photo` can start several outputs. The input file is never changed.

## Formats

A library reads and writes only the codecs that are passed to it, which keeps browser bundles small.

| Import | Formats |
| --- | --- |
| `jpegCodec` from `purejsimage/codecs/jpeg` | JPEG. The other codecs follow the same pattern. |
| `allWebCodecs` from `purejsimage/codecs/web` | JPEG, PNG, WebP and AVIF |
| `allCodecs` from `purejsimage/codecs/all` | Those, and JPEG XL, GIF, TIFF, BMP, ICO, TGA, QOI, Netpbm, Radiance HDR and JPEG 2000 |

- JPEG 2000 is read only.
- HEIC is experimental and read only. It is never part of `allCodecs`. It comes from
  `purejsimage/codecs/experimental/heic`. Such files often carry HEVC video data, which may be
  covered by patents. The MIT license of this package grants no patent rights for it.
- Scientific and geographic files have readers instead of codecs. [inspect.md](inspect.md) opens
  them, and [index.md](index.md) lists every format.
- Animated GIF, WebP and APNG files stay animated with `images.open(file, { animated: true })`.

## Size and shape

| Step | Result |
| --- | --- |
| `resize({ width })` or `resize({ height })` | The other side follows from the shape of the image. |
| `resize({ width, height })` | Fills the box and cuts off the rest. |
| `resize({ width, height, fit: 'inside' })` | Fits in the box. One side can be shorter. |
| `resize({ width, height, fit: 'contain', background: '#ffffff' })` | Fits in the box and pads it. |
| `crop({ x, y, width, height })` | Keeps a rectangle, counted from the top left. |
| `autoOrient()` | Turns the picture upright, as its EXIF orientation says. |
| `rotate(90)`, `flip()`, `flop()` | Turns clockwise, or mirrors top to bottom or left to right. |

Steps run in the order in which they are written. `withoutEnlargement: true` keeps small images at
their size. `position` moves the cut of a filled box, for example `position: 'north'`.

Other steps are `grayscale()`, `modulate()`, `blur()`, `sharpen()`, `composite()` for a watermark
and `text()`.

## Output

| Step | Common options |
| --- | --- |
| `jpeg()` | `quality` 1 to 100, 80 by default. `optimize: true` for a smaller file. `background` behind transparent pixels, white by default. |
| `webp()` | `quality`, or `lossless: true` |
| `png()` | `compressionLevel`, `palette: true`, `quantize: { colors: 64 }` |
| `avif()` | `quality`, `effort` |

Without one of these steps the output keeps the input format. The result goes to one of these.

| Call | Gives |
| --- | --- |
| `toFile(path)` | A file, in Node.js |
| `toUint8Array()`, `toBuffer()`, `toBlob()` | Encoded bytes |
| `toRaw({ format: 'rgba8' })` | Pixels: `data`, `width`, `height`, `stride` |

EXIF, color profile and XMP are left out unless the chain has `keepExif()`, `keepIcc()` or
`keepXmp()`. A photo with EXIF data can contain the place where it was taken.

## Fit a file under a byte limit

`encodeToSize` tries quality settings and returns the best one that fits.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const photo = await createImageLibrary([jpegCodec]).open('galaxy.jpg')
const small = await encodeToSize(photo.resize({ width: 480 }).jpeg(), { maxBytes: 20_000 })
console.log(small.bytes <= 20_000, small.width, small.data.length === small.bytes) // true 480 true
```

It throws `LIMIT_EXCEEDED` when no quality fits. `minQuality` sets the lowest quality to try, and
`fallbackWidth` allows a smaller picture instead of a failure.

## Several sizes from one photo

`variants` reads the photo once and writes every size.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'
import { variants } from 'purejsimage/variants'

const photo = (await createImageLibrary(allWebCodecs).open('galaxy.jpg')).autoOrient()
const files = await variants(photo, {
  thumb: { width: 160, format: 'webp' },
  large: { width: 640, format: 'webp', options: { quality: 82 } },
})
console.log(files.thumb.length < files.large.length) // true
```

## Uploads and limits

`limits` protects a server from files that would use too much memory. A picture over a limit fails
before its pixels are read, when its result or its metadata is requested.

```js
import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
try {
  const photo = await images.open('galaxy.jpg', { limits: { maxPixels: 100_000 } })
  await photo.resize({ width: 100 }).toFile('small.jpg')
} catch (error) {
  if (!(error instanceof ImageError)) throw error
  console.log(error.code) // LIMIT_EXCEEDED
}
```

| `code` | Cause |
| --- | --- |
| `UNSUPPORTED_FORMAT` | No codec in the library recognizes the file. |
| `UNSUPPORTED_OPERATION` | The codec is missing for the output, or cannot do this step. |
| `LIMIT_EXCEEDED` | A limit was reached. The message names it. |
| `INVALID_INPUT` | An option has a wrong value. The message says which. |

The defaults are 268,435,456 pixels, 256 MiB of input and 1 GiB of decoded data.

## In a browser

The same code works with a bundler. The input is a `File`, `Blob` or `Uint8Array`, and `toBlob()`
gives a file to show or send.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
const picker = document.querySelector('input[type=file]')
picker.onchange = async () => {
  const photo = (await images.open(picker.files[0])).autoOrient()
  const blob = await photo.resize({ width: 1024, withoutEnlargement: true }).webp().toBlob()
  document.querySelector('img').src = URL.createObjectURL(blob)
}
```

A page without a build step can load a ready module from a CDN, in versions after 0.28.0. Photo
formats are included. `inspect` loads the rest on first use.

```html
<!doctype html>
<input type="file" accept="image/*">
<img alt="">
<script type="module">
  import { allWebCodecs, createImageLibrary } from 'https://cdn.jsdelivr.net/npm/purejsimage'

  const images = createImageLibrary(allWebCodecs)
  document.querySelector('input').onchange = async ({ target }) => {
    const photo = (await images.open(target.files[0])).autoOrient()
    const blob = await photo.resize({ width: 480 }).webp().toBlob()
    document.querySelector('img').src = URL.createObjectURL(blob)
  }
</script>
```

`https://unpkg.com/purejsimage` works too. A site in use is safer with a fixed version, such as
`purejsimage@1.2.3`, in the address.

The [method reference](https://purejsimage.com/docs/api/) describes every option. The
[image pipeline guide](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md)
covers drawing, animation, HDR, metadata and memory use in detail.
