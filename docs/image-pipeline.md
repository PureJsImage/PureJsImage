# Image pipeline: edit, convert and encode

Every step of `createImageLibrary` in detail, with examples. For a new size, format or byte limit,
[`convert`](convert.md) is shorter.

## Ordinary image pipeline

To convert a transparent PNG to a JPEG, register both formats. JPEG cannot store transparency.
Set `background` to the color you want behind the image. This example uses white.

```ts
import { createImageLibrary } from "purejsimage";
import { jpegCodec } from "purejsimage/codecs/jpeg";
import { pngCodec } from "purejsimage/codecs/png";

const images = createImageLibrary({ codecs: [jpegCodec, pngCodec] });
const image = await images.open("input.png");

await image
  .autoOrient()
  .resize({ width: 1200, withoutEnlargement: true })
  .jpeg({ quality: 80, background: "#ffffff" })
  .toFile("output.jpg");
```

For smaller JPEGs at similar visual quality, use `.jpeg({ quality: 80, optimize: true })`.
Quality ranges from 1 to 100 and defaults to 80. The optimized encoder uses different quantization
steps, so the same quality number can produce a different file size and visual score. It uses 4:4:4
chroma at quality 95 and above unless you set `chromaSubsampling`. Baseline output uses up to 1 MiB
of coefficients to choose Huffman codes before it starts writing scan data. For larger images it
can keep the standard codes when the first blocks show little potential for savings. Adding
`progressive: true` uses full-image coefficient storage. Both optimized modes use TypeScript.

### Make a JPEG thumbnail

Download the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg) as
`galaxy.jpg`. Save this as `resize.mjs`:

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('galaxy.jpg')
await photo.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toFile('thumb.jpg')
```

Run `node resize.mjs` with Node.js 22 or newer to get a **480 × 326** thumbnail.

### Choose codecs, steps and an output

`open` returns a promise. Each later step returns a new image and reads no pixels until the result
is written, so one image can start several outputs. The input file is never changed.

A library reads and writes only the codecs that are passed to it.

| Import | Formats |
| --- | --- |
| `jpegCodec` from `purejsimage/codecs/jpeg` | JPEG. The other codecs follow the same pattern. |
| `allWebCodecs` from `purejsimage/codecs/web` | JPEG, PNG, WebP and AVIF |
| `allCodecs` from `purejsimage/codecs/all` | Those, and JPEG XL, GIF, TIFF, BMP, ICO, TGA, QOI, Netpbm, Radiance HDR, JPEG 2000 (read only) and PSD (read only) |

Animated GIF, WebP and APNG files stay animated with `images.open(file, { animated: true })`.

| Step | Result |
| --- | --- |
| `resize({ width })` or `resize({ height })` | The other side follows from the shape of the image. |
| `resize({ width, height })` | Fills the box and cuts off the rest. `position: 'north'` moves the cut. |
| `resize({ width, height, fit: 'inside' })` | Fits in the box. One side can be shorter. |
| `resize({ width, height, fit: 'contain', background: '#ffffff' })` | Fits in the box and pads it. |
| `crop({ x, y, width, height })` | Keeps a rectangle, counted from the top left. |
| `autoOrient()` | Turns the picture upright, as its EXIF orientation says. |
| `rotate(90)`, `flip()`, `flop()` | Turns clockwise, or mirrors top to bottom or left to right. |
| `jpeg()` | `quality` 1 to 100, 80 by default. `background` behind transparent pixels, white by default. |
| `webp()` | `quality`, or `lossless: true` |
| `png()` | `compressionLevel`, `palette: true`, `quantize: { colors: 64 }` |
| `avif()` | `quality`, `effort` |

Without an output step the result keeps the input format.

| Call | Gives |
| --- | --- |
| `toFile(path)` | A file, in Node.js |
| `toUint8Array()`, `toBuffer()`, `toBlob()` | Encoded bytes |
| `toRaw({ format: 'rgba8' })` | Pixels: `data`, `width`, `height`, `stride` |

EXIF, color profile and XMP are left out unless the chain has `keepExif()`, `keepIcc()` or
`keepXmp()`. A photo with EXIF data can contain the place where it was taken.

### Refuse files that are too large

`limits` protects a server from files that would use too much memory. A picture over a pixel limit
fails before its pixels are read, when its result or its metadata is requested.

```ts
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
| `INVALID_INPUT` | Check the options and the file contents. |
| `TRUNCATED_INPUT` | Get the complete file before trying again. |
| `CHOOSE_DATASET` | Choose one of the listed images. The first one may be a preview. |
| `NOT_AN_IMAGE` | The file has no image to convert. |

The defaults are 268,435,456 pixels, 256 MiB of input and 1 GiB of decoded data.

### Read the limit and decide whether to retry

This needs version 0.33.0 or newer. Check `error.code` first. When available, `error.details`
gives the `stage`, the name of the `limit`, its `unit`, the amount `allowed` and the amount
`required`. A missing amount is unknown. For example, a source with 6,000 × 4,000 pixels
needs `maxPixels` of at least 24,000,000 even if you want a small thumbnail.

To check a JPEG conversion on the Node.js command line, use a new output name.

```sh
npx purejsimage convert photo.jpg small.jpg --width 800 --max-managed-bytes 8388608 --explain
```

Read `plan.managedMemory.status` in the JSON on stdout. With `fits`, remove `--explain`
to write through a file sink. The command checks the input again. With `over`, compare
`requiredBytes` with the memory you can spare. With `unknown`, the library cannot give an
upper bound. The command refuses both cases before writing. It cannot plan drawing a PDF page.

The budget covers buffers the library manages for this conversion. Leave room for input
you hold, buffers retained by a sink, code, JavaScript objects, runtime APIs and other work.
`--max-bytes` sets a separate limit on the encoded file size.

A failed conversion exits with 1 and prints JSON on stderr. Read `error.details.bytesWritten`
when present. Only retry with a higher budget if it fits your runtime. If an alternative
has `sameOutput: false`, it can change the result. Exit 2 puts a choice on stdout.
Cancellation exits with 130.

### Fit a file under a byte limit

Use `encodeToSize` with a still JPEG or lossy WebP output. The limit includes
file headers and any metadata you keep.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { encodeToSize } from "purejsimage/encode-to-size"

const images = createImageLibrary([jpegCodec])
const photo = (await images.open("upload.jpg")).autoOrient()
const file = await encodeToSize(photo.resize({ width: 1600 }).jpeg(), {
  maxBytes: 500_000,
  minQuality: 50,
})
```

`file.data` holds the encoded bytes as a `Uint8Array`. The result also gives
`format`, `width`, `height`, `quality`, `bytes` and `attempts`. In browsers,
import `createImageLibrary` from `purejsimage/browser` and open a file or bytes.
For WebP, register `webpCodec` and use `.webp()`.

The search starts at the encoder's `quality` setting (100 if omitted). It tries
the minimum (default 1) next, then narrows the range. It returns the highest
quality it tested that fit. File sizes can rise or fall between settings, so
an untested quality might also fit. Set `maxAttempts` from 1 to 100 (default 10).
Dimensions stay fixed unless you set a smaller `fallbackWidth`. If the minimum
quality misses, the search can spend the remaining attempts at that width,
keeping the aspect ratio.

Pass a `sink` to write only the selected file and omit `data`. If no attempt
fits, `ImageError` has code `LIMIT_EXCEEDED` and the sink stays untouched.
Pass a `signal` to cancel. The search can hold two encoded files of up to
`maxBytes` each, plus codec memory. It can reuse up to 8 MiB of resized samples
when the output has fewer pixels than the source. Above `maxCacheBytes`, or
with that option set to zero, retries run the pipeline again.

### Edit pixels and make a round avatar

PureJsImage 0.22.0 adds `purejsimage/rgba`. Resize before calling `toRaw()`
so the full pixel buffer is only as large as the avatar. With a JPEG or PNG
input and the corresponding codecs registered, save the result as PNG to keep
the transparent corners.

```js
import { circle, hasAlpha } from 'purejsimage/rgba'

const photo = await images.open(input)
const avatar = await photo.autoOrient()
  .resize({ width: 128, height: 128, fit: 'cover' })
  .toRaw({ format: 'rgba8' })
circle(avatar)
console.log(hasAlpha(avatar))
const png = await images.fromRaw(avatar.data, avatar).png().toBuffer()
```

`circle()` changes alpha in place. Its one-pixel inner edge scales the
existing alpha, so transparent pixels stay transparent. To apply a separate
grayscale mask, use `mask(avatar, stencil)`.
For a straight RGBA stencil, use `mask(avatar, stencil, { channel: 'luminance' })`
to include the stencil's alpha like Jimp 2.3. The default averages RGB
and ignores stencil alpha like Jimp 1.7. Use `roundCorners(avatar, { radius: 16 })`
to soften all four corners without making transparent pixels visible.

For a JPEG, you can also mask one row at a time. This
version adds alpha after resizing. If you already have straight RGBA8 input,
skip `convertPixelFormat()` so the mask keeps transparent pixels hidden.

```js
import { circleMask } from 'purejsimage/rgba'

const avatarPng = await (await images.open('photo.jpg'))
  .autoOrient()
  .resize({ width: 128, height: 128, fit: 'cover' })
  .convertPixelFormat({ format: 'rgba8', alpha: 1 })
  .composite(circleMask())
  .png().toBuffer()
```

Use `image.composite(rawOverlay(label), { left: 8, top: 8 })` for an existing
raw label. This copies the label pixels once and skips the intermediate PNG.
See the [RGBA helpers](https://purejsimage.com/api/#rgba) for mask channels,
border trimming and visual comparisons.

### Create a canvas and add a border

Install `purejsimage` to run the editing examples. Save each Node example as
`example.mjs` and run `node example.mjs`. See the
[API reference](https://purejsimage.com/docs/api/).

`images.create()` starts a solid or transparent
RGBA8 image. This Node example creates a blue badge with a white border and rounded
corners. In a browser, import `createImageLibrary` from `purejsimage/browser`.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { border } from 'purejsimage/geometry'
import { roundedMask } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 96, height: 48, background: '#2255cc' })
  .warp(border(4, '#ffffff'))
  .composite(roundedMask({ radius: 12 }))
const { data, info } = await badge.png().toBuffer({ resolveWithObject: true })
console.log(info.width, info.height, info.size === data.byteLength) // 104 56 true
```

The default canvas is transparent black. Backgrounds accept `'transparent'`,
`#RRGGBB` or `#RRGGBBAA`. The canvas stores one pixel and generates bands up to
64 KiB or one wide row. Pixel and decoded byte limits still apply to the canvas.

- `border(4, '#ffffff')` adds four white pixels on every side. The default color is black.
- Import `extend` from `purejsimage/geometry` and use
  `.warp(extend({ left: 8, bottom: 4, background: '#ff0000' }))` for individual edges.
  Omitted edges add zero pixels. `extend(8)` adds eight transparent pixels all around.
  A background extension produces RGBA8 and preserves existing alpha.
- To fill from the image itself, set `extendWith` to `'copy'` for the nearest edge,
  `'mirror'` for reflection or `'repeat'` for tiling. These keep the input format.
  Solid and copied borders stream. Large reflections and vertical repeats can use
  [temporary storage](#memory-and-optional-temporary-storage) under the same limits
  as other warps. Set `maxMemoryBytes` to limit in-memory tile storage.
- `roundedMask` multiplies alpha on the current canvas. It accepts a radius in
  pixels or an object with `topLeft`, `topRight`, `bottomLeft` and `bottomRight`.
  Omitted corners stay square. For a photo, use `.ensureAlpha()` before the mask.

### Trim a background and export a channel

These helpers work on full-range `gray8`, `rgb8` and straight
`rgba8` still images. This Node example removes a white border, keeps two pixels
of padding and exports the remaining opacity as a grayscale PNG.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { trim } from 'purejsimage/smart-crop'

const images = createImageLibrary([pngCodec])
const logo = (await images.open('logo.png')).autoOrient()
const cropped = await trim(logo, { background: '#ffffff', threshold: 8, padding: 2 })
if (!cropped.empty) {
  await cropped.image.ensureAlpha().extractChannel('alpha').png().toFile('mask.png')
}
```

`trim` measures the pipeline in its current coordinates. The default background is
the top left pixel. A pixel counts as content when alpha or any premultiplied RGB
component differs by more than `threshold` (0 to 255, default 0). This ignores hidden
RGB at zero alpha. The result includes the crop `region` and a lazy `image`. If every
pixel matches, `empty` is true and the image keeps its dimensions. Keep the input
available and unchanged for measurement and rendering. Each pass reads the pipeline
once. For alpha-only trimming on the original input, use `trimTransparent`.

| Method | Result |
| --- | --- |
| `.to8Bit()` | Convert a still to gray8, rgb8 or rgba8 for editing. Keeps existing alpha. Full-range 8-bit inputs pass through. |
| `.ensureAlpha(0.5)` | Add half coverage if alpha is missing. The default is 1. Existing alpha stays unchanged. |
| `.removeAlpha()` | Return RGB8, including hidden colors at zero alpha. |
| `.flatten({ background: '#ffffff' })` | Blend over white and return RGB8. The default is black. |
| `.extractChannel('red')` | Return one gray8 channel. Choose red, green, blue or alpha, or use a zero-based index. A missing channel raises an error. |

For mixed 8-bit and 16-bit photos, use `image.to8Bit().ensureAlpha()` before
applying a mask. This explicitly reduces precision on that branch. Keep the
original `image` for native-depth output. The conversion uses the decoder’s
display ranges when available. Otherwise it maps integer samples across their
range and floating-point samples from 0 to 1. Use `window()` for a custom
grayscale range or `convertPixelFormat()` to specify a float range.

### Get encoded output details or a data URL

`toBuffer()` still returns the bytes by default.
Pass `{ resolveWithObject: true }` to get `{ data, info }` in Node or a browser.
The library reads the encoded header in memory to report width, height, format,
MIME type, channel count and size in bytes. The input is encoded once.

For a small inline image, use the optional `purejsimage/output` helpers.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { toDataURL } from 'purejsimage/output'

const images = createImageLibrary([pngCodec])
const swatch = images.create({ width: 16, height: 16, background: '#289654' })
const url = await toDataURL(swatch.png())
console.log(url.startsWith('data:image/png;base64,')) // true
```

Use `toBase64(image)` from the same import for the text alone. Both functions
accept `{ signal }` as a second argument. They encode chunks directly into text.
The returned string holds about four characters per three bytes. Use `toSink()`
for large files when you can send binary data.

### Resize without enlarging small uploads and write a stream

This Node example writes a thumbnail to a writable stream and checks its byte count.

```ts
import { createWriteStream } from 'node:fs'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { nodeSink } from 'purejsimage/streams/node'

const images = createImageLibrary([jpegCodec])
const photo = (await images.open('photo.jpg')).autoOrient()
const thumb = photo.resize({
  width: 480, height: 320, fit: 'cover', withoutEnlargement: 'clamp',
}).jpeg({ quality: 82 })
const info = await thumb.toSink(nodeSink(createWriteStream('preview.jpg')), {
  resolveWithObject: true,
})
console.log(info.width, info.height, info.size)
```

- In a browser worker, `job.resize` accepts the same kernels, `withoutReduction`
  and `withoutEnlargement` settings as `resize()`.
- With `'clamp'`, a 96 × 64 input stays 96 × 64. For `cover` and `fill` each
  requested dimension is capped at the available size. The older boolean
  `withoutEnlargement: true` still produces the requested box for those fits.
  With `contain`, the image can keep its size inside a padded canvas.
- `withoutReduction: true` prevents downscaling. A `cover` crop can still remove
  edges. A `contain` canvas can grow to hold the original pixels.
- `toFile(path, { inferFormat: true })` selects a registered encoder from the
  extension. An explicit encoder takes precedence. By default the path has no
  effect on the format. Use a fresh destination path. For Node file inputs,
  `toFile` rejects the same file, including hard links and symbolic links.
  An interrupted write can remove a partially written destination.
- Both `toFile` and `toSink` return `undefined` by default. Pass
  `{ resolveWithObject: true }` for planned width and height, format, MIME type
  and bytes sent to the sink. A downstream sink that edits the file can change
  its length. Use `toBuffer` for channel information from the encoded header.

In Node, import `nodeSource` and `nodeSink` from `purejsimage/streams/node`.
In a browser, import `streamSource`, `responseSource` and `webSink` from
`purejsimage/streams`. Use `await images.open(await nodeSource(readable))` or
`await images.open(await streamSource(readableStream))`. For a successful fetch
response use `await responseSource(response, { maxInputBytes, signal })`.
The helper also accepts a trusted URL and disables redirects when it fetches.
Validate any user-supplied URL against your own allowlist before fetching.

Readers finish ingesting the encoded file before decoding. They retain it in
64 KiB pages for random access and reject inputs over `maxInputBytes` (32 MiB
by default). Use a file path or an HTTP range source for larger inputs. Writers
wait for each write before accepting another chunk and close or abort the
destination. Pass `{ signal }` to `toSink` to cancel a blocked `nodeSink` or
`webSink` write. For example, `await photo.png().toSink(webSink(writable), { signal })`.
Use the adapter's own `{ signal }` option when writing to it directly. A split
input stream can have another reader. Cancelling your branch leaves that reader
in control of its copy.

### Draw a badge and place several overlays

Use `purejsimage/drawing` for filled rectangles,
ellipses, polygons, lines and shadows. Coordinates start in the upper left.
This example writes a 160 × 80 PNG in Node.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { cssColor, dropShadow, ellipse, rectangle } from 'purejsimage/drawing'
import { layers } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 160, height: 80 })
  .composite(layers([
    { input: rectangle({ x: 8, y: 8, width: 140, height: 60 }, 'navy') },
    { input: ellipse({ x: 20, y: 18, width: 40, height: 40 }, 'gold') },
  ]))
  .composite(dropShadow({ dx: 3, dy: 4, radius: 3, color: cssColor('#0006') }))
await badge.png().toFile('badge.png')
```

- For encoded images and prepared layers, `image.composite([{ input: logoBytes,
  left: 8, top: 8 }, { input: rawOverlay(pixels) }])` applies up to 64 overlays
  in order. It uses the same stages and southeast default as individual calls.
- For one pass over the base rows, use `layers` with up to 256 raw images or
  prepared layers. Raw images default to the upper left and are copied once at
  preparation. Use `{ input: pixels, tile: true }` for a repeated watermark.
  Each tile needs one extra output-width row. Budget for the overlay pixels.
- `{ input: pixels, operation: 'dest-in' }` keeps the base through a raw mask.
  Porter-Duff operations use straight RGBA8 across the canvas, treating pixels
  outside the positioned source as transparent. Color blends use `blend` instead.
- `joinChannel(image, grayPixels)` from `purejsimage/rgba` adds or replaces alpha.
  Use `joinChannel(redImage, [green, blue, alpha])` for equally sized gray8
  planes. Omit alpha for RGB. `replaceChannel('red', plane)` is a layer.
- `cssColor` accepts named CSS colors, short or long hex, RGB and HSL.
  `boxShadow` draws a rectangular shadow. Apply `dropShadow` separately to
  the current RGBA8 silhouette. Both use a box blur, radius 0 to 128. Leave
  room for the shadow with `extend`. The silhouette blur rejects a row window
  over 16 MiB or a radius plus vertical offset over 512 pixels.

`path(d, color)` accepts SVG path commands
`M L H V C S Q T A Z` and their lowercase forms. Use a third argument for a centered
stroke with butt caps and miter joins. The same stroke width works on
`rectangle`, `ellipse` and `polygon`. Use two layers for both fill and stroke.
Paths use the nonzero winding rule and buffer one clipped color row.
A path can have up to 65,536 vertices, with a limit of 16,777,216 edge
checks across rows before the four coverage samples per row.

Use `linearGradient(from, to, stops)` or `radialGradient(center, radius, stops)`
as a shape color. The points use canvas coordinates. Give 2 to 64 stops in
ascending order, each with an `offset` from 0 to 1 and a CSS `color`.
Pass the same gradient to `.text()` with the `gradient` option. Leave out
`color` when using a text gradient. Text shadows and outlines use solid colors.

For an existing straight RGBA8 bitmap, `floodFill(pixels, x, y, color, options)`
from `purejsimage/rgba` fills connected neighbors in four directions in place.
Supply a packed `0xRRGGBBAA` color. The default `tolerance` is zero per
channel. The default `maxWorkingBytes` is 16 MiB for a visited bit per pixel
and a span stack. A scratch limit error leaves the bitmap untouched.
`colorDiff(first, second)` compares packed colors with Jimp's squared distance.
It can exceed 1 when the alpha bytes differ.

### Write JPEG credits and density

Import `jpegMetadataSink` from
`purejsimage/jpeg-metadata`. Use
`await photo.jpeg().toSink(jpegMetadataSink(sink, { dpi: 300, exif: { artist: 'A. Lee' } }))`
with an ordinary JPEG encoder. Leave out `keepExif()` when setting EXIF or DPI.
The helper writes a fresh directory with printable ASCII artist, copyright,
software and description fields and optional orientation 1 to 8. Use
`xmp` for a complete UTF-8 packet. Each must fit one APP1 segment.

For an existing single JPEG, use `await writeJpegMetadata(bytes, sink, options)`
from the same import. This copies compressed scans without decoding pixels.
Omitted segments stay intact. Set `exif` or `xmp` to `null` to remove it.
Replacing EXIF discards old tags. Include orientation if the pixels still
depend on it. When changing DPI on a tagged file, replace or remove EXIF too.
Compound files, extended XMP replacement and arbitrary EXIF merging are
unsupported. Other application markers may contain private data.

### Copy XMP between file formats

`readXmp` and `writePhotoMetadata` from
`purejsimage/photo-metadata` work on encoded single JPEG, still PNG and still
WebP files. For example, use `const xmp = await readXmp(jpegBytes)` and
`if (xmp) await writePhotoMetadata(webpBytes, sink, { xmp })`. A packet may
include location or personal data. Only copy it when appropriate for the recipient.

Pass `exif` to write a fresh directory with the same selected fields as the JPEG
helper above. Omitted tags in that directory are lost. Setting `xmp` or
`exif` to `null` removes that segment. Omitting either option keeps that segment.
The helper copies encoded pixels to the sink and closes it. Keep the encoded
input available until the write finishes.

The packet must fit a single standard JPEG APP1 segment. PNG output uses
uncompressed iTXt. Reading compressed PNG text requires `DecompressionStream`
and accepts up to 128 KiB of compressed input. The helper treats XMP as UTF-8
text and does not parse or update the XML.

When EXIF has no orientation, `metadata()` and `autoOrient()` can use
`tiff:Orientation` from one standard, uncompressed UTF-8 XMP packet up to
64 KiB in JPEG, PNG, WebP and still AVIF. Native AVIF transforms take
priority. If you copy XMP after rotating the pixels, remove or update the
old orientation first to avoid rotating the image twice.

### Find near-duplicate photos

Use `perceptualHash` to rank possible matches
before reviewing them. Hash each image once and store its 16 hex digits.

```ts
import { hammingDistance, perceptualHash } from 'purejsimage/similarity'

const first = await perceptualHash((await images.open('original.jpg')).autoOrient())
const second = await perceptualHash((await images.open('copy.jpg')).autoOrient())
console.log(hammingDistance(first, second))
```

The result counts differing bits from 0 to 64. A smaller number means the
previews have more similar patterns. Solid colors can give the same hash,
so check the images before removing files. Keep Jimp hashes in a separate
index. [Compare two photos in the browser](https://purejsimage.com/guides/find-duplicate-images/).

### Make a placeholder and keep photo credits

Make the preview from a still image or
a selected frame, before choosing an encoder or asking to keep metadata.

```ts
import { createPlaceholder } from 'purejsimage/placeholder'
import { keepPhotoCredits } from 'purejsimage/codecs/jpeg'

const photo = (await images.open('photo.jpg')).autoOrient()
const { dominantColor, blurHash } = await createPlaceholder(photo)
const thumbnail = await keepPhotoCredits(photo, ['copyright'])
  .resize({ width: 400, withoutEnlargement: true })
  .jpeg()
  .toBuffer()
```

`dominantColor` is the average color in the most common group of similar
colors in a 32 × 32 sample. Use it as a CSS background. Display the BlurHash
at the photo's aspect ratio. The defaults are four horizontal components,
three vertical components and white behind transparent pixels. Set
`componentsX` and `componentsY` from 1 to 9 and `background` to `#RRGGBB`.

For JPEG input, `keepPhotoCredits(photo)` copies printable ASCII Artist and
Copyright strings from the first EXIF directory. Pass a list to keep fewer.
The encoder gets fresh EXIF with only the selected tags. If none are present,
it gets no EXIF. Calling `keepExif()` cannot restore other tags. Check the
credit text itself before sharing it. ICC preservation is a separate choice.

`decodeBlurHash(hash, width, height, punch)`
from `purejsimage/placeholder` returns opaque RGBA8 pixels. The default
`punch` is 1. Request up to 4,096 pixels per side and 1,048,576 pixels total.

### Pick a crop or trim transparent borders

Use `resize({ width: 400, height: 400, fit: "cover", position: { x: 0.8, y: 0.2 } })`
to keep a point near the upper right in view. Coordinates run from 0 to 1
from the top left. The crop centers on the point where the edges allow it.
Call `autoOrient()` first to use display coordinates. Cover and contain also
accept `center` (default), `north`, `northeast`, `east`, `southeast`, `south`,
`southwest`, `west` and `northwest`. With contain, gravity places the image
inside the padded canvas.

```ts
import { smartCrop, trimTransparent } from "purejsimage/smart-crop";

const photo = await images.open(input);
const crop = await smartCrop(photo, { width: 400, height: 400 });
const thumbnail = await crop.image.jpeg().toBuffer();

const logo = await trimTransparent(await images.open(logoBytes), { threshold: 8 });
if (!logo.empty) await logo.image.png().toFile("trimmed.png");
```

Start with an open still image or one selected frame, before applying transforms.
Both helpers return a source-pixel `region` and an oriented `image` ready to encode.
Pass a `signal` to cancel planning. Pass it again when writing to cancel that step.

Choose `position: 'entropy'` in `smartCrop` to
favor a crop with a diverse range of brightness values. It slides a luma
histogram over the oriented preview and breaks ties toward the center.
For `trim`, specify `preserve: ['top', 'left']` to leave those edges intact.
The other two edges still use the requested padding and threshold.

Resize also accepts `kernel: 'cubic'` (Catmull-Rom, alias `'bicubic'`),
`'mitchell'` and `'lanczos2'`. The default remains `'lanczos3'`. To clip a
rotation to the original size, use `.warp(rotateFixed(30))` with
`rotateFixed` from `purejsimage/geometry`. Angles are clockwise in degrees.
The warp storage settings below apply.

By default, `smartCrop` scores contrast and color on an oriented preview up to
128 pixels per side. It can miss the subject. Pass an explicit `position` to
skip the preview. JPEG can use reduced decoding for the preview. Other codecs
may decode every row. Encoding reads the source again and requests the chosen
rectangle when the decoder supports it.

`trimTransparent` scans for pixels whose 8-bit alpha exceeds `threshold` (0 to
255, default 0). If none qualify it returns `empty: true` and the top-left
source pixel as a 1 × 1 crop. Check `empty` before writing.

### Make several sizes from one upload

Use `variants` with a still image to write JPEG, WebP or PNG files.
Version 0.24.0 also accepts `format: 'avif'` with the AVIF codec registered. Each name
takes resize settings, a format and optional encoder options. Register each
input and output codec with the library.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { webpCodec } from "purejsimage/codecs/webp"
import { variants } from "purejsimage/variants"

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = (await images.open("upload.jpg")).autoOrient()
const files = await variants(photo, {
  thumb: { width: 320, format: "webp" },
  large: { width: 1280, format: "webp", options: { quality: 82 } },
  fallback: { width: 1280, format: "jpeg" },
})
```

`files.thumb`, `files.large` and `files.fallback` contain encoded bytes. In a
browser, import `createImageLibrary` from `purejsimage/browser` and open a
`File` or bytes. Before calling `variants`, you can use `autoOrient()`,
`keepExif()` and `keepIcc()`. Put each resize in the request.

Give an output its own `sink` to stream the file and receive `undefined` for
that name. A slow sink pauses the pass. Pass `{ signal }` as the third argument
to cancel. On failure, open sinks are aborted. Closed files remain in place.

Matching sizes and filters share resized rows. Baseline JPEG can reconstruct
several scales in one scan. Progressive JPEG keeps the coefficients needed by
the largest scale. Import `explainVariants` from the same entry and call it
with the same arguments to see the passes, decode scales and shared resize
groups. Planning opens the decoder and can read the whole input.

Each pass runs up to eight encoders. The default grouping limit is 64 MiB or
`maxDecodedBytes`, whichever is smaller. Each output counts at least four bytes
per pixel. An output above the grouping limit runs alone. Set `maxBatchBytes`
in the third argument to adjust grouping. Decoder state, encoder scratch space,
orientation storage and returned files can use additional memory.

### Limit JPEG working memory

For [a single `convert` call](convert.md#limit-memory-for-one-jpeg-resize), pass
`maxManagedBytes` in the third argument. It also counts the file probes and metadata reads
before the JPEG pass. The separate `limits.maxWorkingBytes` controls preview storage.

Set `maxWorkingBytes` to reserve space for one JPEG thumbnail or a set of
JPEG variants. The limit covers buffers managed by one call. Process RSS can
be higher. Each concurrent call has its own budget.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { explainImage } from "purejsimage/evidence"
import { encodeWithBudget, explainVariants, variants } from "purejsimage/variants"

const images = createImageLibrary([jpegCodec])
const photo = await images.open("upload.jpg")
const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
const thumb = photo.resize({ width: 640 }).jpeg()
const plan = await explainImage(thumb, budget)
console.log(plan.workingMemory)
const bytes = await encodeWithBudget(thumb, budget)

const sizes = {
  small: { width: 320, format: "jpeg" },
  large: { width: 1280, format: "jpeg" },
} as const
const passes = await explainVariants(photo, sizes, budget)
const files = await variants(photo, sizes, budget)
```

The plan reports `requiredBytes`, `fits` and a list of `buffers` with the
outputs that use each one. It counts decoder storage, progressive coefficients,
orientation, filters, queued rows, encoder scratch space and collected bytes.
Matching outputs share resized rows. The planner can split a batch into passes
and reserves space for earlier results and cached filter tables. Execution
checks every pass before opening the first destination.

The planner reserves a conservative upper bound for encoded chunks and the
contiguous result. It can reject a request even if the actual compressed file
would be small. To stream, plan with `destination: "sink"` in `explainImage` and
pass `sink` to `encodeWithBudget`. For variants, put the sink on its request.
Caller-owned inputs, sink storage, JavaScript objects and runtime overhead
fall outside the limit. [Local measurements](../benchmark/README.md#jpeg-working-memory)
show the difference between reservations and peak RSS.

Use the single-threaded reference JPEG codec with optional `autoOrient()`,
one resize and JPEG output. Orientation storage stays in memory. The budget
does not change quality, dimensions or pixels. The decoder counts embedded ICC
profiles up to 16 MiB, including chunks, the assembled profile, matrix or table transforms,
lookup tables and row storage. Accelerators, metadata preservation and other operations raise
`UNSUPPORTED_OPERATION` when their storage cannot be bounded. The decoder
requires 2 MiB for header inspection. A smaller budget or a pass that cannot
fit raises `LIMIT_EXCEEDED` during execution. Planning alone does not enforce
a budget on a later ordinary `toBuffer()` call.

### Row filters and watermarks

Use `blur({ sigma: 1 })` to soften an image, `grayscale()` for Rec. 709 gray bytes, or `modulate()` to adjust brightness, saturation, hue, and lightness.

`sharpen()` applies an unsharp mask after a downscale. `composite()` draws an encoded overlay, such
as a PNG logo, at a gravity position or pixel offset. Both work on streamed rows, so they do not
hold a full copy of the image:

```ts
import { readFile } from "node:fs/promises";

const watermark = await readFile("watermark.png");

await (await images.open("input.jpg"))
  .autoOrient()
  .resize({ width: 1200, withoutEnlargement: true })
  .sharpen({ sigma: 1 })
  .composite(watermark, { gravity: "southeast", opacity: 0.8 })
  .jpeg({ quality: 80 })
  .toFile("output.jpg");
```

Import `blendMode` from `purejsimage/rgba`. To darken a photo with a watermark,
use `.composite(watermark, { blend: blendMode('multiply') })`.
For a lighter result, use `screen`. Omit `blend` for ordinary source-over. Other choices are `overlay`,
`darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`
and `exclusion`. Use `add` for a sum capped at 255 per channel. These modes work with encoded images, raw overlays and text.
They blend overlapping colors in encoded byte space. Masks change alpha only.

A grayscale photo becomes RGB when you draw on it with `composite()` or `text()`, so a red
logo stays red. This is also what sharp does. It applies to gray and fully transparent overlays too.
Call `grayscale()` after the last overlay to get one gray channel. A grayscale ICC profile does not
fit RGB pixels, so PNG output with `keepIcc()` then fails with `INVALID_INPUT` until you do.

### Warp an image

Import transforms from `purejsimage/geometry` in Node or a browser.
This Node example moves a mask one pixel right and leaves the new left edge black.

```ts
import { createImageLibrary } from 'purejsimage'
import { affine } from 'purejsimage/geometry'

const images = createImageLibrary([])
const mask = images.fromRaw(Uint8Array.of(10, 20, 30), { width: 3, height: 1, format: 'gray8' })
const shift = affine([1, 0, 0, 1], { dx: 1, interpolation: 'nearest' })
console.log([...(await mask.warp(shift).toRaw()).data]) // [0, 10, 20]
```

Use `.warp()` on still images with full-range `gray8`, `rgb8` or straight `rgba8` pixels.
Transforms keep the input format and canvas. Set `width` or `height` to change the canvas.
Integer coordinates mark pixel centers, starting at the top left. Content outside the canvas
is clipped. Bilinear sampling weights colors by alpha. Choose `nearest` for masks and labels.
The default background is transparent black on RGBA and black on gray or RGB.
Use `background: 'extend'` to repeat edge pixels, or give a `#rrggbb` or `#rrggbbaa` color.
On gray or RGB, translucent backgrounds are composited over black.

| Transform | Coordinates and options |
| --- | --- |
| `affine([a, b, c, d], { dx, dy })` | Map a source pixel to `(a*x + b*y + dx, c*x + d*y + dy)`. Translation defaults to zero. The matrix must be invertible. |
| `skew({ x: 12, y: 0 })` | Shear about the top-left pixel by angles in degrees, strictly between -90 and 90. Use `dx` or `dy` to reposition the result. |
| `fisheye({ strength: 0.6 })` | Magnify the center or pinch it with a negative strength. Range -0.5 to 1. Set `centerX`, `centerY` and `radius` in pixels. The default circle is centered and spans the shorter canvas dimension. Pixels outside it stay in place. |
| `displace(map, { x: 10, y: 0 })` | Shift by up to `x` and `y` pixels. Red and green control the two axes. Gray controls both. A value of 128 means no shift, 0 means full negative shift and 255 means full positive shift. |

Supply a displacement map with `width`, `height`, `format` and `data` (a `Uint8Array`).
Optional `stride` counts bytes per row. The transform copies up to 8 MiB of map samples
(one byte per gray pixel or two per RGB or RGBA pixel). A smaller map works too.
Nearest-neighbor sampling stretches the map to the output canvas.

Forward transforms that need at most 256 source rows and 8 MiB of row data stream directly.
For reverse traversal and wider windows, the transform stores a copy of the source padded to
32 × 32 tiles. It writes one band of 32 rows at a time and reads through a cache of at most
256 KiB. The output block holds up to 64 KiB or one wide row. The `maxMemoryBytes` option
limits the in-memory tile store per transform, separate from scratch space, maps and output.
The default is 64 MiB. Set it to zero to require external storage for tiled transforms.
Node uses memory unless you [enable temporary files](#memory-and-optional-temporary-storage).
Browsers cap the memory store at 64 MiB and try IndexedDB above the limit. External storage
can reduce process RSS and adds I/O. If neither backing store fits, the operation fails.
Use a streaming output sink to avoid collecting the result in memory.

### Clean up a scan or mask

Use `purejsimage/filters` in Node or a browser.
Save a scan with dark text on white paper as `scan.png`. This Node example removes
isolated specks, thickens dark strokes by one pixel and writes `clean.png`.
For a 16-bit scan, `to8Bit()` converts this copy to 8-bit values before filtering.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { dilate, median, threshold } from 'purejsimage/filters'

const images = createImageLibrary([pngCodec])
const scan = await images.open('scan.png')
await scan
  .to8Bit()
  .grayscale()
  .filter(median(3))
  .filter(threshold(128))
  .filter(dilate({ foreground: 'dark' }))
  .png()
  .toFile('clean.png')
```

Filters work on still images and animation frames with full-range
`gray8`, `rgb8` or straight `rgba8` pixels. They keep the input dimensions and format.
Each filter buffers at most 31 input rows plus an output block and row scratch space.
Larger windows cost more CPU time. Repeated edge pixels fill missing neighbors.

| Filter | Behavior |
| --- | --- |
| `median(size)` | Take the middle value per color channel. Use an odd side length from 1 to 31. The default is 3. |
| `dilate(options)`, `erode(options)` | Grow or shrink light foreground in a square radius of 1 to 15 pixels. The default radius is 1. Set `foreground: 'dark'` to reverse polarity or `channel: 'alpha'` to change only RGBA coverage. |
| `convolve({ width, height, kernel, scale, offset })` | Supply odd dimensions from 1 to 31 and a flat row-major array. Weights stay in the order given. Divide the weighted sum by `scale` (default `max(1, sum of weights)`), add `offset` (default 0), then round and clamp. |
| `threshold(128)` | Map rounded Rec. 709 luma at or above the cutoff to white and lower values to black. Pass `{ grayscale: false }` as the second argument to compare channels separately. |
| `sepia()`, `recomb(matrix)` | Tint RGB or RGBA pixels or mix channels using one matrix row per output channel. A 3 × 3 matrix keeps alpha. Both 4 × 4 and 4 × 5 matrices require RGBA and can change alpha. A fifth column adds an offset per channel, with 1 equal to 255. |

Color filters operate on encoded samples, including hidden RGB at zero alpha.
To mix alpha into a color or change it with a matrix, use
[`ensureAlpha()` and a four-row matrix](migrate-from-imagescript.md#check-colors-and-edges).
See [filter migration notes](jimp-parity.md#filters-in-0240)
for a custom kernel and opening and closing examples.

### Measure an image and choose a threshold

`purejsimage/statistics` measures a still image after the
operations you have applied. The helpers work in Node and browsers. This Node
example turns a scan into a black and white mask.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { threshold } from 'purejsimage/filters'
import { stats } from 'purejsimage/statistics'

const images = createImageLibrary([pngCodec])
const scan = (await images.open('scan.png')).grayscale()
const report = await stats(scan)
console.log(report.luma.mean, report.luma.histogram[255], report.otsuThreshold)
await scan.filter(threshold(report.otsuThreshold)).png().toFile('mask.png')
```

Use full-range `gray8`, `rgb8` or straight `rgba8` pixels. Measure before selecting
an encoder or requesting metadata preservation. Each call accepts an optional
`signal` for cancellation.

- `stats(image, { colors: 8 })` returns the dimensions, format, pixel count, opacity
  flag, channel statistics, luma statistics, entropy in bits, sharpness, Otsu cutoff,
  palette and dominant color. Each channel includes 256 histogram counts, the minimum
  and maximum with their first coordinates, sum, sum of squares, mean and sample
  standard deviation. Sharpness uses a four-neighbor Laplacian on rounded Rec. 709 luma.
- `histogram(image)` returns the dimensions, format, channel counts in storage order
  and luma counts. These counts include hidden RGB and any alpha channel.
- `palette(image, { colors: 4 })` returns up to four `{ r, g, b, count }` entries in
  decreasing order of frequency. Request 1 to 256 entries. The default is 8.
  Colors with the same high four bits in each channel share a bucket. Each entry
  gives its rounded mean color. Fully transparent pixels are skipped. Other pixels
  count equally.
- `dominantColor(image)` returns the first palette entry or `null` if none remain.
  Pass `minAlpha` to skip pixels below a byte value from 1 to 255. Set `ignoreBlack`
  or `ignoreWhite` to skip dark or light backgrounds when other colors are present.
  The default `threshold` of 60 excludes colors with all three channels below 60
  or above 195, respectively.
- `averageColor(image)` returns `{ r, g, b }` weighted by alpha. A fully transparent
  image gives black.
- `otsuThreshold(image)` returns the lowest cutoff that maximizes separation between
  dark and light pixels. A single luma value gives a fallback of 128.
  `const mask = await otsu(image)` applies that cutoff when you render the mask.
  Values at the cutoff become white.
- `const photo = await normalize(image, { lower: 1, upper: 99 })` stretches each
  color channel between the selected percentiles. Defaults are 0 and 100.
  Flat channels and alpha stay unchanged. Set `mode: 'luma'` to scale RGB together
  using the luma range. Values outside the byte range are clipped.

Import the helpers you need from `purejsimage/statistics`. Each measurement reads
the pipeline once. `stats` uses fixed tables and three rows of luma. The palette
table takes 128 KiB for RGB or RGBA and 512 bytes for gray. `normalize` and `otsu`
read once to measure, then run the source and earlier operations again on render.
Keep the source available and unchanged for both passes. This saves a full output
bitmap at the cost of repeating that work. Decoders and earlier operations still
have their own memory requirements.

### Adjust color and opacity

Use `adjust` from `purejsimage/filters` to combine several
changes in one row pass. This Node example lightens midtones, increases contrast
and reduces each color channel to eight levels.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { adjust } from 'purejsimage/filters'

const images = createImageLibrary([pngCodec])
const photo = await images.open('photo.png')
const effect = adjust({ gamma: 1.3, contrast: 0.1, posterize: 8 })
await photo.filter(effect).png().toFile('poster.png')
```

`adjust` builds byte lookup tables in the order below. For a different order,
chain individual filters such as `.filter(invert()).filter(gamma(2))`.

| Filter | Behavior |
| --- | --- |
| `linear(gain, offset)` | Multiply by gain, add the offset (default 0), round and clamp. Supply a number or three RGB values for each option. Three values require RGB or RGBA. |
| `gamma(value)` | Raise each normalized color sample to the power of `1 / value`. The value must be positive and defaults to 2.2. Values above 1 lighten midtones. |
| `contrast(value)` | Use a value from -1 to 1. Zero preserves the original values. Positive values increase contrast around 127. |
| `invert()` | Replace each color byte with 255 minus its value. |
| `posterize(levels)` | Round to the nearest of 2 to 256 evenly spaced levels per color channel. |
| `opacity(factor)`, `fade(amount)`, `opaque()` | Multiply alpha by a factor from 0 to 1, multiply by one minus the fade amount, or set alpha to 255. These require RGBA. Use `opacity: 'opaque'` in `adjust` for full coverage. |

Import these helpers from `purejsimage/filters` and pass each row filter to `.filter()`.

| Helper | Behavior |
| --- | --- |
| `invertLightness()`, `invertValue()` | Invert HSL lightness or HSV value and keep alpha. |
| `recolor('navy')` | Replace RGB and keep input alpha. Supply a CSS color, a packed 0xRRGGBBAA number or matching raw pixels. The filter copies a raw color image once. |
| `colorToAlpha({ color: 'white' })` | Remove a color and its contribution to partially transparent edges in RGBA8. Omit the color to use the top-left pixel. |
| `tint('navy')` | Tint RGB or RGBA in Lab using an opaque CSS color. Taper the tint near black and white. |
| `vibrance(0.4)` | Adjust muted RGB colors from -1 to 1. Keep the alpha channel. |
| `orderedDither(4)` | Apply a 4 × 4 Bayer matrix with 2 to 256 levels per color channel. |
| `grain({ seed: 7, amount: 12 })`, `noise(options)` | Add uniform noise shared across colors for grain, or per channel for noise. The unsigned 32-bit seed defaults to 1 and the amplitude defaults to 16 byte levels. The sequence restarts on each frame. |
| `boolean(pixels, 'xor')` | Combine corresponding bytes, including alpha, with `'and'`, `'or'` or `'xor'` (`'eor'`). The filter copies the matching raw operand once. |

Two helpers take an image directly. `unflatten(photo)` makes pure white
transparent and preserves other alpha values. `bandbool(photo, 'or')`
combines channels into a single gray8 channel, including alpha in the calculation.

### Add text

`letterSpacing` adjusts glyph advances in pixels.
For an outline and offset shadow, add `stroke: { width: 1, color: '#ffffff' }`
and `shadow: { dx: 2, dy: 2, color: '#00000080' }` to the text options. The
stroke and shadow extend beyond the measured text box. Stroke widths are 1 to
16 pixels. Large effects can exceed the text work limit.

For BMFont assets, import `loadBitmapFont` from `purejsimage/text`. Pass the
XML or ASCII descriptor string and an array of decoded gray8 or RGBA8 pages
in page ID order. For example, `loadBitmapFont(descriptor, [page])` uses a
single page. The loader retains up to 16 MiB of gray or alpha coverage.
Choose the ink with `color`. Set `size` to the original font size for native
spacing. Binary descriptors, packed channels and multicolor glyphs are unsupported.

Load a TrueType (.ttf) or OpenType (.otf) font once and reuse it across images. Supply your own font as a
`Uint8Array` or `ArrayBuffer`. In a browser, use `await file.arrayBuffer()` or
the bytes from a fetch response.

```ts
import { readFile } from "node:fs/promises";
import { loadFont } from "purejsimage/text";

const font = loadFont(await readFile("caption.ttf"));
await (await images.open("input.jpg"))
  .resize({ width: 1200 })
  .text("Alpine tundra", { font, size: 48, color: "#ffffff", left: 24, top: 16 })
  .jpeg({ quality: 80 })
  .toFile("captioned.jpg");
```

`size` is the em size in pixels, up to 4,096. `left` and `top` position the line box. Each overrides
that axis of `gravity`, which defaults to `southeast`. Use `maxWidth` to wrap at spaces,
`align` for left, center or right alignment, and `lineHeight` to set the distance between
baselines in pixels. Long words can break between characters. A tab counts
as one space. The default color is black.
Use `#RRGGBB` or `#RRGGBBAA` with an optional `opacity` from 0 to 1.

For WOFF 1, use `await loadFontAsync(bytes)` from `purejsimage/text`. It also accepts
TTF and OTF. Compressed WOFF tables require `DecompressionStream` in Node or the browser.

Import `measureText` from `purejsimage/text` and
pass the same font and wrapping options you use to draw the label.

```ts
const layout = measureText("Alpine tundra", { font, size: 48, maxWidth: 240 })
console.log(layout.width, layout.height, layout.lineCount, layout.boxWidth)
```

The width measures the longest line. The box reserves 240 pixels for
alignment. A glyph can extend outside its line box.

Text runs in pipeline order on still images with 8-bit gray, RGB or straight-alpha RGBA rows. Gray rows
become RGB, so the text keeps its color. The renderer
clips the coverage mask to visible text. It places glyphs at quarter-pixel horizontal positions.

Use `fontStack([primary, fallback])` from `purejsimage/text`
to try up to 16 loaded fonts in order for each code point. The first font sets line
heights and the baseline. Kerning applies within one font. The stack has its own glyph cache.

All sizes and positions share a cache of up to 1,024 glyph masks and 2 MiB of pixels per font.
The input file and the expanded WOFF font must each fit within 32 MiB. A clipped mask can
use up to 16 MiB. A string can contain up to 16,384 UTF-16 code units.

The renderer reads simple and composite TrueType outlines, CFF 1 Type 2 outlines
(including CID-keyed fonts), and Unicode cmap formats 4 and 12. Missing
characters use glyph zero. Kerning supports horizontal `kern` format 0 and `GPOS` pair
formats 1 and 2 that adjust the first glyph's advance in the default Latin or DFLT language system.
Type 2 charstrings allow up to 48 operands on the stack, 10 nested subroutine calls and
65,536 outline points per glyph. Accented `endchar` glyphs can use an ISOAdobe or
custom name-keyed charset.
Complex shaping, bidirectional layout, hinting, phantom-point attachments, color glyphs,
font collections, CFF2 and WOFF2 are unsupported.

### Convert raw RGBA bytes to PNG

Pass a typed array to `fromRaw()` with its dimensions and pixel format.
Use `toRaw()` on a still image or a selected frame to collect tightly packed
pixels without a file encoder.

```ts
import { createImageLibrary } from "purejsimage"
import { pngCodec } from "purejsimage/codecs/png"

const images = createImageLibrary([pngCodec])
const icon = images.fromRaw(Uint8Array.of(255, 100, 70, 255, 82, 58, 158, 255), {
  width: 2, height: 1, format: "rgba8",
})
const pixels = await icon.toRaw()
const png = await icon.png().toBuffer()
```

The default is a copy. Set `ownership: "borrow"` to read a stable input view
directly. Specify `stride` in bytes for padded rows. Raw gray, RGB and RGBA
accept 8-bit, 16-bit and float32 samples. Use `toRaw({ format: "rgba8" })`
to request display bytes from integer samples. Float input needs an explicit
range in `convertPixelFormat()`. Resize before collecting to limit output memory.

In a browser, use `images.fromCanvas(canvas)` or `images.fromImageData(data)`
with the browser entry. Draw the result with
`ctx.putImageData(await image.toImageData(), 0, 0)`.
[Try the Canvas demo and pixel recipes](https://purejsimage.com/raw-pixels/).

### Convert a static SVG icon to PNG

Use the separate helper for SVG strings. Register
the PNG codec in `images` and pass the rendered pixels to `fromRaw()`.

```ts
import { rasterizeSvg } from 'purejsimage/svg'

const icon = rasterizeSvg(
  '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#473fc4"/></svg>',
)
const png = await images.fromRaw(icon.data, { ...icon, ownership: 'borrow' }).png().toBuffer()
```

Set one of `width`, `height` or `scale` to render
directly at the size you need. For example, `rasterizeSvg(source, { width: 128 })`
allocates a 128-pixel-wide canvas and calculates the height from the aspect ratio.

Draw rectangles with optional rounded corners,
circles, ellipses, lines, polylines, polygons and paths. Paths accept
`M L H V C S Q T A Z` or their lowercase forms. Set `fill-rule="evenodd"`
to cut holes regardless of contour direction. Under uniform scaling, strokes
support dashes, offsets, butt, round or square caps and miter, round or bevel joins.

Use local `linearGradient` and `radialGradient` paints under positive axis-aligned
scaling. A radial focus must lie inside its circle. For horizontal text, supply
a solid fill and a `font` from [`loadFont()`](#add-text) or `fontStack()`.
Text accepts translation and uniform positive scaling.

Use inline styles or a local stylesheet, `use` with local shapes or symbols,
nested group clips, alpha or luminance masks and simple blur, offset or shadow
filters. See the [SVG example and limits](migrate-from-imagescript.md#render-a-static-svg)
for supported selectors and coordinates. Scripts and external resources are
unsupported. Input is limited to 1 MiB and output to 16,777,216 pixels and
65,536 pixels per side. The helper allocates a full RGBA8 canvas. Group effects,
masks and filters can need extra full-size layers, limited to 64 MiB in total.

### In a browser

Import the core from `purejsimage/browser`. Use `File`, `Blob`, `ArrayBuffer`, `Uint8Array` or an
explicit `ImageSource` as input. A browser cannot open a local path string or call `toFile()`;
return a `Blob` or bytes instead. This example uses the prebuilt JPEG, PNG, WebP and AVIF group:

```ts
import { createImageLibrary } from "purejsimage/browser";
import { allWebCodecs } from "purejsimage/codecs/web";

const webImages = createImageLibrary(allWebCodecs);

export async function resizeUpload(file: File): Promise<Blob> {
  const image = await webImages.open(file);
  return image.autoOrient().resize({ width: 1200, withoutEnlargement: true }).png().toBlob();
}
```

Use [a dedicated Web Worker](browser-support.md#run-a-thumbnail-in-a-web-worker)
for crop, resize and encode jobs. The optional `purejsimage/worker` entry
supports transferable buffers, progress and cancellation. The
[image demo](https://purejsimage.com/demo/) uses the same public pipeline.
A browser worker can also [orient a phone photo and enforce an upload
limit in the worker](browser-support.md#compress-a-photo-before-upload).
Set `maxQueuedBytes` on the client to cap the combined input size of waiting
jobs before copying or transferring buffers. The active job has its own
`maxInputBytes` limit. In the worker, `serveImageWorker(library, { maxCacheBytes: 0 })`
disables the resized pixel cache during a quality search.

TIFF remains an explicit `purejsimage/codecs/tiff` import because including it would substantially
increase the web-focused bundle. Use `purejsimage/codecs/all` when you need every stable codec. See the [API reference](https://purejsimage.com/api/) for
inputs, outputs and limits, and the [native precision guide](native-precision.md) for supported
high-depth transforms, color handling and explicit sample conversion.

### Parallel PNG compression

Pass `threads` to `open()` to let Node compress PNG scanlines on its shared libuv thread pool.

```ts
const image = await images.open(input, { threads: 4 });
const bytes = await image.png({ compressionLevel: 6 }).toBuffer();
```

The default is one thread. Pass a positive safe integer to request more. Node uses at most four
jobs per image, capped by the available CPUs and the configured libuv pool size. Each job can
hold 384 KiB of filtered input and a 32 KiB dictionary. Allow roughly 1.5 MiB per job for these buffers, zlib
state and temporary copies of compressed output. The encoder can reuse another 384 KiB for
filtering scanlines. The output sink uses memory separately.

Parallel compression uses more CPU at once and can change the file size. The pixels stay identical.
Images with at most 384 KiB of filtered scanlines, single-threaded runtimes and browsers with
CompressionStream use the sequential compressor and produce the default bytes. CompressionStream
does not expose a preset dictionary or a sync flush for joining chunks.
[CompressionStream interface](https://compression.spec.whatwg.org/#compressionstream).

### Show what is left of a damaged JPEG

A JPEG file can end too early or have wrong bytes in the middle. `tolerantDecoding` in `open()` says what
happens then.

| Value | Result |
| --- | --- |
| `false` | Any damage is an error. |
| `true`, the default | Restart markers in the wrong order are repaired, and a progressive file in which a scan ends too early is shown with less detail. Other damage is an error. |
| `'partial'` | You get the rows that can be read. The rest is gray. A damaged color profile is left out. |

The error text says how many rows can be read. After decoding, `image.damage` has the number of whole rows
and a sentence for people. It is `undefined` when the file has no damage.

```ts
const image = await images.open(input, { tolerantDecoding: 'partial' });
const raw = await image.toRaw();
if (image.damage) console.warn(image.damage.rows, image.damage.message);
```

Rows from `damage.rows` on can hold a part of the picture, wrong colors or gray. Do not measure them.
To check a file, use `tolerantDecoding: false` and decode all its pixels. Metadata alone does not show damage.
`convert`, `openImage`, `preview` and `view` take the same option, and their report has the sentence.
On the command line it is `--tolerant-decoding partial`.

### Recover a PNG with a missing palette entry or extra scanline data

Register `createPngCodec({ invalidPaletteIndex: 'opaque-black' })`
from `purejsimage/codecs/png` in place of `pngCodec`. PNG and APNG pixels
that reference a missing palette entry then decode as opaque black.
The default codec and `open(input, { tolerantDecoding: false })` reject
those pixels. The option does not repair a malformed palette or extra rows.

If a known producer adds bytes after the last declared row, set
`maxExtraInflatedBytes` on `createPngCodec()` separately. The default is zero.
Choose an allowance from 0 to 65,536 bytes per raster. The decoder still
checks the stream checksum and counts the extra bytes toward `maxDecodedBytes`.
Strict decoding disables both recovery options.

### Limit WebP decoder tables

In 0.22.0, `open(input, { limits: { maxWebpHuffmanBytes: 2 * 1024 * 1024 } })`
sets a 2 MiB allowance for Huffman groups and tables per frame. The default
is 8 MiB. This applies to lossless WebP and compressed alpha. Exceeding it
raises `LIMIT_EXCEEDED`. Set pixel and input limits separately. See the
[local Worker tests](../examples/worker-upgrade/) for both formats.

### Choose AVIF precision and color

Register `avifCodec` from
`purejsimage/codecs/avif` and use `image.avif({ lossless: 'rgb' })` for
logos, text or graphics. It stores 4:4:4 color and keeps alpha and RGB
under transparent pixels at the chosen precision. The default is 8 bits.
Set `bitDepth: 10` or `bitDepth: 12` for higher precision. Omit `quality`,
`effort`, `alpha` and `background` in this mode.
The older `lossless: true` preserves the converted 4:2:0 planes, so RGB can
change. See the [AVIF limits](codecs/avif-codec-support.md#encode)
and the [watermark example](../examples/migrations/imagescript.ts).

For lossy stills, `image.avif({ quality: 85, chromaSubsampling: '444' })`
keeps full color resolution. Use `tileSize: 512` to write a grid. For an
[AVIF animation](https://purejsimage.com/docs/api/avif/), open a supported
sequence with `animated: true`. Frames are independent unless you set
`keyFrameInterval` above 1.

### Indexed PNG output

When 8-bit RGB or RGBA output has 256 or fewer colors, `png()` also compresses an indexed version
and writes whichever file is smaller. The pixels are the same.

- On the benchmark logo crop, GIF frame, palette BMP and palette TIFF inputs, the indexed files
  were 36% to 73% smaller.
- The encoder holds compressed output in memory until the image needs a 257th color or ends.
  Photos usually pass 256 colors in the first rows.
- Grayscale and 16-bit output keep their own color types.
- Pass `palette: false` to always write grayscale, RGB or RGBA.

### Compare PNG filters or reduce colors

```ts
const lossless = await image.png({ optimize: true }).toBuffer();
const indexed = await image.png({ quantize: { colors: 128, dither: 0.5 } }).toBuffer();
```

For still PNG, `optimize: true` compares the ordinary output with unfiltered
and Paeth-filtered versions and keeps the smallest complete file. It spends
extra CPU and stages up to 16 MiB per candidate in addition to normal encoder
storage. If the ordinary file crosses that limit it streams that version.
Level 0 skips the comparison.

`quantize` opts into **lossy** indexed PNG or APNG. It accepts 8-bit grayscale,
RGB or RGBA. Choose 2 to 256 colors (default 256) and a Floyd-Steinberg
`dither` strength from 0 to 1 (default 0). Dithering can soften color bands
and increase file size. Partial alpha can change and fully transparent pixels
share one entry. Omit `optimize` and `palette: false`. Preserving a grayscale
ICC profile with indexed output is unsupported.

The quantizer holds all input samples to build one palette for the whole
image or animation. Set `quantize.maxWorkingBytes` to change the 64 MiB default.
It counts sample bytes, frame delays, 4 MiB for palette work, up to 32 index
rows, two optional error rows and an index canvas for animation. The sample
bytes must also fit `maxDecodedBytes`. A request over budget fails with
`LIMIT_EXCEEDED` before writing. Allow extra memory for decoding, compression,
the output, JavaScript objects and runtime overhead.

### Crop a JPEG without recompressing pixels

```ts
const cropped = await (await images.open(input))
  .autoOrient()
  .crop({ x: 16, y: 32, width: 320, height: 240 })
  .keepExif()
  .jpeg({ preserveCoefficients: true })
  .toBuffer();
```

The crop origin must fall on the JPEG block grid after any earlier turns or flips.
For 4:2:0 images, both coordinates must be multiples of 16. The right and bottom
edges can end between blocks. This path holds the source coefficients in memory.
It supports 8-bit grayscale and common YCbCr JPEGs. Omit quality and resize settings.
A partial edge block can retain data outside the visible crop. For redaction, use
a regular pixel crop and re-encode the result without preserved metadata.

### Control lossy WebP size and memory

`image.webp({ quality: 80, effort: 6 })` writes smaller photos and takes twice
as long. The level can change file size and decoded colors. Alpha stays exact.
You can combine `effort` with `lowMemory`. Photos at equal visual quality,
measured between quality 75 and 85:

| Effort | Time | File size |
| --- | --- | --- |
| 0 to 2 | 36% to 40% less | 7% to 11% larger |
| 3 | 17% less | 4% larger |
| 4, the default | | |
| 5 | 28% more | 1% to 2% smaller |
| 6 | Twice as long | 2% to 3% smaller |

See [file sizes at matched visual quality](../benchmark/ordinary/README.md#webp-quality).

`image.webp({ quality: 80, lowMemory: true })` keeps up to 144 rows of luma and
72 rows of each chroma plane. It samples the first band to choose encoder settings,
so pixels and file size can differ from the default. Compressed output and the
alpha channel of nonopaque images can still grow with image size.

### Choose the time for lossless WebP

Use `image.webp({ lossless: true, effort: 1 })` when writing must be quick. The
decoded pixels are the same at every level. Time and size next to the default:

| Effort | Time | Icons and plots | Screenshots | Photos |
| --- | --- | --- | --- | --- |
| 0 or 1 | 75% to 85% less | 40% larger | 20% larger | 24% larger |
| 4, the default | | | | |
| 6 | 50% to 70% more | 2% smaller | 1% smaller | Same size |

We measured 1,173 icons and plots, 242 screenshots and 63 photos. Levels 4 and 5
write the same files. `convert` always uses the default.

### Animated PNG, GIF and WebP

Add `limits: { maxAnimationPixels: 100_000_000 }`
beside `animated: true` to limit the total source pixels processed.
A 1000 × 1000 canvas with 100 frames fits exactly. Small updates still
count as full frames, even if you resize the output. A stored loop count adds
no frames. Keep `maxPixels`, `maxFrames` and `maxDecodedBytes` for separate
limits on frame size, count and memory.

For timed HEIC, `maxFrames` limits both the encoded
samples, including hidden references, and the playback frames. A partial final
repeat can expand playback beyond the sample count. `maxAnimationPixels` uses
the larger count before you select a range. Reconstructing references can
also hit this limit when frames appear out of decode order or you select a
single dependent HEIC frame.

```ts
const sticker = await (await images.open(input, { animated: true }))
  .resize({ width: 320 })
  .gif()
  .toBuffer();

const favicon = await (await images.open(logo)).ico({ sizes: [16, 32, 48] }).toBuffer();
```

- For APNG input, `open(input)` returns the default PNG image. It can be a separate preview.
  Use `{ frame: 0 }` for the first animation frame or `{ frame: n }` for a later one.
  Use `{ animated: true }` with `png()`, `gif()` or `webp()` to convert the whole animation.
  The decoder keeps one RGBA canvas and a buffer for the largest region it must restore.
  GIF stores delays in 10 ms steps and WebP stores milliseconds.
- Use `png()` with `animated: true` to write APNG with frame delays and play counts.
  The first frame becomes the default image. The encoder keeps one canvas and writes only
  the changed rectangle on later frames, including pixels that become transparent.
- `open(input, { animated: true })` decodes every frame of an animated GIF. Crop, resize,
  rotate, flip and flop run on each frame, and `gif()` writes the frames with their delays and
  loop count. `{ frame: n }` decodes one composited frame instead.
- Images with 256 or fewer colors keep their exact colors. Other images get a Wu palette refined
  with k-means, and Floyd-Steinberg dithering that fades out on edges and texture. Pass
  `dither: 0` to turn dithering off.
- GIF transparency is one bit: alpha below 128 becomes transparent.
- Each animated GIF frame stores only the rectangle that changed. Unchanged pixels inside it are
  written as transparent.
- Decoding keeps the compressed file and one RGBA canvas. Encoding keeps the current frame, the
  previous frame and the canvas a viewer would show.
- `openGifAnimation()` and `encodeGifAnimation()` from `purejsimage/codecs/gif` read and write
  frames directly.
- Animated WebP works the same way: `open(input, { animated: true })` decodes every frame, and
  `webp()` writes an animated WebP with lossy or lossless frames, each covering the rectangle that
  changed. WebP and APNG count the first play. GIF counts repeats after the first play.
  All three use zero for infinite playback. When a source exceeds WebP’s limit of 65,535 plays,
  set `webp({ loop })` to a supported count. `openWebpAnimation()` and
  `encodeWebpAnimation()` from `purejsimage/codecs/webp` read and write frames directly. Animated
  WebP output is held in memory until the last frame, because the file starts with its size.
- `ico()` writes one entry per size, up to 256. Sizes below 256 are 32-bit BMP entries for older
  readers, and 256 is a PNG entry.

### Edit a range of animation frames

Apply row filters, overlays and text to each
selected frame of an 8-bit APNG, GIF, animated WebP or supported HEIC sequence.
This example takes frames 2 through 5, applies a gradient bar and sets the
delay to 100 ms.

```ts
import { createImageLibrary } from 'purejsimage'
import { gifCodec } from 'purejsimage/codecs/gif'
import { webpCodec } from 'purejsimage/codecs/webp'
import { linearGradient, rectangle } from 'purejsimage/drawing'
import { vibrance } from 'purejsimage/filters'

const images = createImageLibrary([gifCodec, webpCodec])
const clip = await images.open('clip.gif', {
  animated: true, frameRange: { start: 2, count: 4 }, delayMs: 100,
})
const paint = linearGradient({ x: 0, y: 0 }, { x: 320, y: 0 }, [
  { offset: 0, color: 'navy' }, { offset: 1, color: 'cyan' },
])
await clip.resize({ width: 320, kernel: 'cubic' })
  .filter(vibrance(0.25))
  .composite(rectangle({ x: 0, y: 0, width: 320, height: 6 }, paint))
  .webp({ lossless: true }).toFile('excerpt.webp')
```

Frame numbering starts at zero. Omit `count` to continue through the final
frame. Omit `delayMs` to retain timing. Set it to one integer from 0 to 655,350
for the whole clip or an array with one such value per selected frame. GIF
rounds to 10 ms steps. An explicit range or delay treats a still PNG or HEIC
photo as one frame, subject to `maxAnimationPixels`. With only `animated: true`,
these photos keep their usual still output. Earlier frames may
need decoding to reconstruct the selected canvas. Source limits still apply
to the entire animation. Use `frame` alone for a still output.

Filters run one frame at a time. A render reuses up to 8 MiB of clipped
encoded overlays, also capped by `maxDecodedBytes`. Larger overlays are decoded
again. The decoder and encoder still need their own frame storage. Warps, LUTs,
pixel format conversions and metadata preservation require a still image.

### Assemble an APNG from pixels

The APNG encoder accepts a sync or async iterable of full RGBA8 frames.
For example, use two same-size Canvas `ImageData` snapshots.

```ts
import { encodePngAnimation } from 'purejsimage/apng'

const frames = [
  { data: first.data, durationMs: 250 },
  { data: second.data, durationMs: 750 },
]
const animation = encodePngAnimation(frames, {
  width: first.width, height: first.height, frameCount: frames.length, loop: 1,
})
for await (const chunk of animation) await sink.write(chunk)
await sink.close()
```

Supply tightly packed `Uint8Array` or `Uint8ClampedArray` pixels. The encoder
retains one canvas and queues compressed chunks for the current frame.
`loop: 1` plays once. Zero, the default, repeats forever. The frame count
must be exact. Discard partial output if encoding fails or you cancel it.

### Memory and optional temporary storage

Node orientation and rotation use lazy chunked memory by default. They do not open temporary files.
This default is portable and was 20–28% faster than file storage across the measured orientation
and arbitrary-rotation cases.

Applications can opt into temporary files when reducing Node process RSS matters more than runtime
or filesystem portability:

```ts
const images = createImageLibrary([jpegCodec, pngCodec], { temporaryFiles: true });
```

The opt-in path stores about one padded decoded frame under `os.tmpdir()`. In the measured
4000x3000 RGBA orientation case, file storage reduced peak process RSS from 147.69 MiB to 90.90 MiB
and increased median runtime from 654.72 ms to 820.48 ms. A `tmpfs` still consumes host memory even
though its pages are outside process RSS. PureJsImage probes file creation, writing, reading, and
truncation before consuming image rows. Failed setup or later file writes, including `ENOSPC`, move
the spool to chunked memory and preserve output. For `.warp()`, this fallback must fit
`maxMemoryBytes`. An error that prevents recovery of bytes already
written to the file is reported as a structured `ImageError`.

## Gain-map HDR images

Use the separate `purejsimage/hdr` entry for Ultra HDR and ISO 21496-1 gain-map JPEG or AVIF
workflows. Ordinary JPEG decode continues to return the SDR primary.

```ts
import { openGainMapImage } from "purejsimage/hdr";

const image = await openGainMapImage(input);
try {
  for await (const block of image.render({ displayBoost: 4 })) {
    consumeLinearHdrBlock(block);
  }

  const output = await image
    .crop({ x: 100, y: 50, width: 1200, height: 800 })
    .resize({ width: 600, height: 400, kernel: "lanczos3" })
    .jpeg({ metadataMode: "dual", baseQuality: 90, gainMapQuality: 92 });
} finally {
  image.close();
}
```

The renderer returns independently owned linear `rgbf32` or `rgbaf32` row blocks and preserves
values above SDR white. Transformed rendering keeps the decoded and transformed 8-bit component
rasters inside one shared memory limit chosen by the caller. It does not allocate a complete
adapted Float32 image. JPEG gain-map input is limited to an SDR primary. Re-encoded JPEG primaries
carry PureJsImage's deterministic sRGB ICC profile. The AVIF writer keeps one or three gain
channels and straight alpha on 8-bit SDR or HDR bases with matching sRGB or Display P3 primaries.
See the [gain-map HDR guide](hdr-surgery.md) and the local
[HDR Surgery browser workbench](https://purejsimage.com/hdr-surgery/).

## JPEG XL

Try the [JPEG XL encoder and decoder hub](https://purejsimage.com/jpeg-xl/),
[converter](https://purejsimage.com/jpeg-xl/convert/) or
[exact JPEG round-trip tool](https://purejsimage.com/jpeg-xl/jpeg-recompression/).
Static lossy encoding is Stable for the documented integer subset; lossless remains the default.
At effort 7 and 9, opaque 8-bit sRGB photos use transform, quantization and loop-filter decisions
ported from libjxl, and `distance` follows libjxl's scale. Input without a color tag, such as most
JPEG photos, is encoded as sRGB. With `keepIcc()`, lossless output keeps the source ICC profile
and lossy output writes its equal JPEG XL color description.
[Lossy animation](https://purejsimage.com/jpeg-xl/animation/) remains Experimental.

For stills with an HDR gain map, `jpegxl()` keeps a compatible map through
resizes, crops, quarter turns, flips and automatic orientation. Use
`jpegxl({ gainMap: false })` to strip it. The `purejsimage/jpegxl` entry
also exports `readJpegXlGainMap()`, `embedJpegXlGainMap()` and
`renderJpegXlGainMap()`.

For large stills, `images.open(input, { threads: 3 })` can use extra workers
for decoding or effort-1 encoding. Each extra lossless encoder worker can
use 128 MiB plus its heap. Browsers need a same-origin module worker.
See the [worker limits](codecs/jpegxl-codec-support.md) before raising
the default of one thread.

For a JPEG photo, pick the call by what you need. Sizes are for a 4.6 MB, 12-megapixel JPEG on
Node.js 22:

| Goal | Call | Output | Time |
| --- | --- | ---: | ---: |
| Exact copy of the JPEG that can be restored byte for byte | `transcodeJpegToJpegXl(bytes)` from `purejsimage/jpegxl` | 4.0 MB | 2 s |
| Smallest lossy file | `.jpegxl({ mode: 'lossy', effort: 7, distance: 1 })` | 2.8 MB | 25 s |
| Faster lossy file | `.jpegxl({ mode: 'lossy', distance: 1 })` (effort 3) | 3.5 MB | 6 s |
| Exact pixels, such as artwork or screenshots | `.jpegxl()` (lossless default) | 14 MB | 29 s |

Exact transcode needs, among other checks, Exif orientation 1 and either no ICC profile or the
checked sRGB profile. JPEGs that fail a check get `UNSUPPORTED_OPERATION`; encode those with
`.jpegxl()` instead.

Pixel-lossless encoding preserves supported sample values. Exact JPEG recompression preserves the
eligible original JPEG bytes, including reconstruction data. Native sample preservation is
separate from a resized or display-mapped export. Explore those differences in the
[native inspector](https://purejsimage.com/jpeg-xl/native/) and the
[progressive/region explorer](https://purejsimage.com/jpeg-xl/progressive/).

The [JavaScript comparison](https://purejsimage.com/jpeg-xl/comparison/) reports measured quality,
size, speed and API boundaries for PureJsImage, jSquash, jxl-oxide-wasm and wasm-vips. It retains
failures and incomplete comparisons, along with each library’s strengths.
The tools use the repository build, which can be ahead of npm; the comparison names its tested
revision. See the [API and precision guide](jpeg-xl.md) and
[comparison methods and results](../benchmark/jpegxl/comparison/REPORT.md).
