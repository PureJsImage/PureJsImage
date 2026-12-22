# Convert a photo to the size and format you need

## Quick Answer

Import `convert` from `purejsimage/convert`. Pass a file and one flat object, the recipe. You get the
new bytes, the size, the settings that were used and a list of what the new file no longer holds.
The same import takes a path in Node.js and a `File` in a browser.

**Unreleased.** `purejsimage/convert` needs a [local build](image-inspector.md#install-the-local-build).
Photos work now: JPEG, PNG, WebP, AVIF, GIF, BMP, TIFF, JPEG XL and the other
[supported formats](https://purejsimage.com/codecs/). Files with measured values, such as 16-bit gray, microscope
stacks and elevation models, give an error that says "Not built yet". Use
[`preview`](image-inspector.md) for those.

## Make a small WebP

Download the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg) as
`galaxy.jpg`. Save this as `small.mjs` and run `node small.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage/convert'

const result = await convert('galaxy.jpg', { format: 'webp', width: 400, maxBytes: 8_000 })
await writeFile('galaxy.webp', result.bytes)
console.log(result.report)
```

The command does the same work and prints JSON:

```sh
purejsimage convert galaxy.jpg galaxy.webp --width 400 --max-bytes 8000
```

Photos are turned upright. Nothing is enlarged. EXIF, XMP and the color profile are never copied, and
the colors are changed to sRGB first.

## Recipe

| Field | Meaning |
| --- | --- |
| `format` | `jpeg`, `png`, `webp`, `avif` or `gif`. The command takes it from the output name |
| `accept` | The formats that the receiver takes, instead of `format` |
| `width`, `height` | The largest size. The shape stays the same |
| `fit` | With both sides set: `inside` (default), `cover`, `contain` or `fill` |
| `maxPixels` | The largest number of pixels |
| `region` | `{ x, y, width, height }` in pixels of the upright picture |
| `frame` | One frame of an animation or one page |
| `background` | A color such as `#ffffff` for transparent areas in a JPEG |
| `quality` | 1 to 100. The default is 80 for JPEG and WebP and 72 for AVIF |
| `lossless` | Exact pixels in WebP or AVIF. PNG is always exact |
| `maxBytes`, `maxBase64Bytes` | A limit for the file, or for its Base64 text |

A wrong field name gives an error with the right one.

## Stay within a size limit

A limit is never passed. The quality goes down to 50 first, and then the picture gets smaller. With
`cover`, `contain` or `fill` the size stays and the quality can go down to 1. When nothing fits, the
error states the smallest file that was reached.

## Send a picture to a service or a model

Say what the receiver takes. The numbers belong to that service, so look them up.

```js
const { bytes, mimeType, unchanged } = await convert('screenshot.png', {
  accept: ['png', 'jpeg', 'webp'],
  width: 1568,
  height: 1568,
  maxPixels: 1_200_000,
  maxBase64Bytes: 400_000,
})
```

A file that already fits comes back unchanged. That needs an accepted format, one frame, upright
pixels and no GPS position. Otherwise the pixels decide. When more than half of them equal their
left neighbour, as in most screenshots, PNG and lossless WebP come first. For photos, the first of
JPEG, WebP and AVIF in your list is used. An animation gives its first frame, unless `accept` holds
only one format.

## See what was lost

`changes` lists each loss with a code. `report` has the same facts as text.

| Code | Meaning |
| --- | --- |
| `TURNED` | The file stores the picture on its side |
| `METADATA_DROPPED` | The file held EXIF, a GPS position, a color profile or XMP |
| `METADATA_NOT_CHECKED` | This format was not checked for them |
| `ALPHA_FLATTENED` | Transparent areas were filled |
| `FRAMES_DROPPED` | The file has more frames than the output |
| `PRECISION_REDUCED` | The file has more bits for each sample |
| `QUALITY_CHOSEN` | A size limit lowered the quality or the size |
| `POSITION_DROPPED` | The file has a place on a map |
| `BLANK_OUTPUT` | Every pixel is the same or transparent |

The gain map of an HDR photo and the second picture of a phone photo are left out without a code.

`recipe` holds every setting that was used. Run it on the same file, version and runtime to get the
same picture again. JPEG, WebP, AVIF and GIF files are the same byte for byte. A PNG holds the same
pixels, but Node.js can split its data into chunks in another way, so the file can differ by a few
bytes.

## More than one output

`convertMany` decodes the photo once for all plain outputs:

```js
import { convertMany } from 'purejsimage/convert'

const { small, square } = await convertMany('galaxy.jpg', {
  small: { format: 'webp', width: 400 },
  square: { format: 'jpeg', width: 200, height: 200, fit: 'cover' },
})
```

`explainConvert` takes the same arguments as `convert` and tells the size, the losses and the memory
without decoding pixels. Pass `{ sink }` as the third argument to write to a sink instead of memory.
With `accept` or a size limit, the finished file is held in memory first.

## When a file holds several images

`convert` does not guess. It throws a `ChoiceError` with a code such as `CHOOSE_DATASET`, the
`choices`, and `suggested`, a full recipe that would run. Set `choose: 'suggested'` to accept the
suggestion at once. The command prints the same facts with exit code 2. Exit code 0 is success and 1
is a failure.

HEIC needs an explicit choice, because it can be covered by patents. Pass `experimentalHeicCodec` from
`purejsimage/codecs/experimental/heic` in the `codecs` option.
