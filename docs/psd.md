# Read a PSD or PSB file

PureJsImage reads Photoshop files (`.psd`) and large ones (`.psb`) in Node.js and in browsers. It
gives you the finished picture, a list of the layers, and each layer as a picture of its own. It does
not write PSD files. It needs version 0.30.0 or newer.

```js
import { writeFile } from 'node:fs/promises'
import { convert, inspect } from 'purejsimage'

const small = await convert('art.psd', { format: 'webp', width: 800 })
await writeFile('art.webp', small.bytes)
console.log(small.width, small.height) // 32 32

const { layers } = await inspect('art.psd')
for (const { name, kind, dataset, x, y } of layers.items) {
  console.log(name, kind, x, y) // Layer 1 copy pixels 0 8
  if (dataset === undefined) continue
  const layer = await convert('art.psd', { format: 'png', dataset })
  await writeFile(`layer-${dataset}.png`, layer.bytes)
}
```

The numbers in the comments are those of a
[small sample with masks](https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/psd/mask-density-layervectormask.psd).
Save it as `art.psd`. `npx purejsimage convert art.psd layer.png --dataset 2` does the same for one
layer.

## The finished picture

Photoshop stores the finished picture next to the layers. `convert`, `preview` and `openImage` use it
when you give no `dataset`.

| Color mode | Result |
| --- | --- |
| RGB, gray, indexed | The colors of the file, changed to sRGB when a supported profile is present |
| Black and white | Black and white. The reader ignores the color profile. |
| CMYK | sRGB with the color profile. Without a profile, a simple formula that is only close. |
| Lab | sRGB |
| Duotone | The gray picture. The inks are not applied, and the report says so. |
| Multichannel | No picture of all channels. `dataset: 1` and higher open each channel in gray. |

Files with 1, 8, 16 and 32 bits for each sample work. 32-bit samples can be brighter than white. That
part is cut off. Transparent parts stay transparent. Saved selections are not part of the picture, and
`inspect` says how many there are. Spot colors are not drawn.

Photoshop mixes white into partly transparent pixels in the finished picture. The reader takes
that white out. Other programs can store the color directly. When the file does not name Adobe as
the writer, the reader estimates which method was used. For a single plain RGB or gray layer that
covers the canvas at 8 or 16 bits, it can compare a row with the layer. Pale colors can still look
too dark. Check them against a PNG exported by the original program. The estimate applies only to
the finished picture.

## A file without a finished picture

Photoshop asks about "Maximize Compatibility" when it saves. Without it, the stored picture is blank
white. PureJsImage never returns that blank picture. `inspect` and the error of `convert` say what the
file has instead:

- `dataset: 1` is a small preview of the whole drawing, when the file holds one. It is usually 160
  pixels wide.
- The layers follow it. Each one can be opened alone.

For the whole picture in full size, open the file in Photoshop and save it with "Maximize
Compatibility" switched on.

## Layers

`layers.count` is the number of all layers and groups. `layers.items` has up to 40 of them, from the
bottom of the stack up.

| Field | Content |
| --- | --- |
| `name`, `groups` | The name, and the names of the groups around the layer |
| `kind` | `pixels`, `text`, `shape`, `fill`, `adjustment`, `smart-object` or `group` |
| `dataset` | The number that opens the layer. A layer without pixels has none. |
| `x`, `y`, `width`, `height` | The place on the canvas. A layer can reach over its edges. |
| `visible` | `false` when the layer or a group around it is hidden |
| `opacity`, `fillOpacity`, `blend` | How it is mixed with the layers below |
| `mask`, `clipped`, `effects` | A mask (`on` or `off`), clipping to the layer below, and effects such as `drop-shadow` |
| `text`, `adjustment` | The words of a text layer, and the type of an adjustment |

Pass `layers.nextDataset` as the `dataset` for the next call of `inspect`. After the first page,
a page with no pixel layers has no dataset. The list skips it and the first report says so. A
file with 5,000 layers stays a short report: one pass reads the list in pieces of 4 KiB and keeps the
place and name of each layer. The text and the effects are read for the 40 layers of the page.

The first layer has index 0. Use its `dataset` to open it. Dataset 0 refers to the finished picture.
Opacity and fill opacity run from 0 to 1. A missing fill opacity means 1.
The report shortens names over 100 characters and text over 500. It lists up to ten enclosing groups.

A layer is drawn alone, with its transparency and its mask. These parts are listed and not applied:
opacity, fill opacity, blend mode, clipping, effects and a soft edge of the mask. The `changes` of `convert` then
have the code `PARTS_NOT_DRAWN`, and the message names each part. Text comes as the pixels that
Photoshop stored. The library does not put layers together.

This Node.js example reads [a tiny file](../tests/fixtures/psd/layer-name-emoji.psd) of the repository. Set
`file` to your own artwork.

```js
import { convert, inspect } from 'purejsimage'

const file = 'tests/fixtures/psd/layer-name-emoji.psd'
const [layer] = (await inspect(file)).layers.items
const png = await convert(file, { format: 'png', dataset: layer.dataset })
console.log(layer.opacity, png.width, png.height) // 0.5 4 4
console.log(png.report) // Lists the opacity left out of the PNG.
```

## Use it as a codec

`inspect`, `convert`, `preview` and `openImage` load the PSD code when they meet such a file. A library
that you make with `createImageLibrary` needs the codec:

```js
import { readFile, writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { psdCodec } from 'purejsimage/codecs/psd'

const images = createImageLibrary([psdCodec, pngCodec])
const image = await images.open(await readFile('art.psd'))
await writeFile('art.png', await image.keepIcc().png().toUint8Array())
```

`allCodecs` from `purejsimage/codecs/all` contains it too.

## Memory

Rows are read and decoded in bands of up to 64. A thumbnail 400 pixels wide from a picture of 10,000 x
10,000 pixels needed 13 to 63 MiB of memory above the running program, for files of 43 MB to 1.2 GB.
In raw and PackBits files a crop normally decodes only its rows.
The check for white can also sample rows across the picture, even for a small crop.

ZIP needs `DecompressionStream` with deflate. If it is missing, save with PackBits (RLE) or
without compression. ZIP works with one stream for the whole
picture or one per channel, including files from ImageMagick. The reader tries one stream first.
If it ends after one channel, the reader scans the compressed data with a 64 KiB buffer to
find the other streams. It unpacks the rows above a crop too.

## Not supported

- Writing PSD files.
- Putting layers together, and drawing effects, adjustments, or text that has no stored pixels.
- Smart objects open as the pixels that Photoshop drew. The file inside is not read.
