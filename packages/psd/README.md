<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/psd/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/psd">Source</a>
</p>

# Convert PSD files and layers to PNG, JPEG or WebP

`@purejsimage/psd` turns a Photoshop file into a picture, lists its layers, and saves one layer as a PNG with transparency. It reads PSD and PSB in Node.js 22 or newer and in browsers. It needs no native module and no Photoshop.

## Installation

```sh
npm install @purejsimage/psd
```

npm also installs [PureJsImage](https://www.npmjs.com/package/purejsimage) 0.30.0 or newer, below 1.0, and nothing else.

## Usage

Get a small sample with five layers, or use your own file.

```sh
curl -fsSL https://github.com/PureJsImage/PureJsImage/raw/main/tests/fixtures/psd/mask-density-layervectormask.psd -o art.psd
```

Save this as `art.mjs` and run `node art.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { openPsd, psdToImage } from '@purejsimage/psd'

const { bytes, width, height } = await psdToImage('art.psd')
await writeFile('art.png', bytes)
console.log(`${width} x ${height}, ${bytes.length} bytes`)

const psd = await openPsd('art.psd')
for (const { layer, name, x, y, visible, hasPixels } of psd.layers) {
  console.log(layer, name, x, y, visible)
  if (!hasPixels) continue
  const image = await psd.toImage(layer)
  await writeFile(`layer-${layer}.png`, image.bytes)
}
psd.close()
```

```text
32 x 32, 1115 bytes
0 Background 0 0 true
1 Layer 1 0 0 true
2 Layer 1 copy 0 8 true
3 Layer 1 copy 2 0 16 true
4 Layer 1 copy 3 0 24 true
```

## Calls

| Call | Result |
| --- | --- |
| `psdToImage(input, options)` | The finished picture, as Photoshop stored it. |
| `openPsd(input, options)` | The open file. Call `close()` when you are done. |
| `psd.width`, `psd.height` | The size of the canvas. |
| `psd.layers` | All layers and groups from the bottom of the stack up. |
| `psd.toImage()` | The finished picture. |
| `psd.toImage(layer, options)` | One layer alone, cut to its place on the canvas. Layers start at 0. |

Both `toImage` and `psdToImage` return `bytes`, `width`, `height`, `mimeType` and `notes`. `input` is a path in Node.js, a `File`, a `Blob`, bytes, or a `URL` object. A server must support byte ranges for a URL.

Options are `format` (`png`, `jpeg`, `webp` or `avif`), `width`, `height`, `region`, `quality`, `maxBytes`, `background`, `signal` and the other fields of [`convert`](https://purejsimage.com/docs/api/convert/) in PureJsImage. Nothing is enlarged. JPEG has no transparency, so `background` fills those parts. The default is white.

| Field of a layer | Meaning |
| --- | --- |
| `layer`, `name` | The number for `toImage`, and the name. |
| `groups` | The names of the groups around it, the outermost first. |
| `x`, `y`, `width`, `height` | Its place on the canvas. It can reach over the edge. |
| `visible` | `false` when the layer or a group around it is switched off. |
| `kind` | `pixels`, `text`, `shape`, `fill`, `adjustment`, `smart-object` or `group`. |
| `hasPixels` | `false` when `toImage` cannot draw the layer. |
| `text`, `opacity`, `blend`, `mask`, `clipped`, `effects` | Present when the layer has them. |

## What works

| Job | |
| --- | --- |
| The finished picture in RGB, gray, indexed, CMYK, Lab and black and white, with 1 to 32 bits | Yes, with its color profile |
| One layer with its transparency and mask | Yes |
| Opacity, blend mode and effects of a single layer | Listed. They are not drawn, and `notes` says so. |
| Mix chosen layers into a new picture | No. You get the finished picture or single layers. |
| Groups, adjustments and empty layers | Listed. They have no pixels of their own. |
| A file saved without "Maximize Compatibility" | Layers, and `toImage('preview')` for a small picture. The finished picture is not in the file. |
| Create or change a PSD | No. Use [ag-psd](https://www.npmjs.com/package/ag-psd). |

## Browsers

```js
import { psdToImage } from '@purejsimage/psd'

const { bytes, mimeType } = await psdToImage(input.files[0], { width: 800, format: 'webp' })
img.src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
```

## Size and memory

- The package is 14 kB. PureJsImage, its only dependency, takes 23 MB in `node_modules`.
- A browser loads 158 kB of compressed JavaScript for the finished picture.
- Peak memory of the Node.js process: 120 MiB for a PSD of 82 MB with 4000 x 3000 pixels and three layers, saved as a PNG of the same size. A preview with `width: 800` needs 87 MiB. Measured with Node.js 26 and PureJsImage 0.30.0 on Linux.

## More

[PSD files in PureJsImage](https://github.com/PureJsImage/PureJsImage/blob/main/docs/psd.md) · [Changelog](https://github.com/PureJsImage/PureJsImage/blob/main/packages/psd/CHANGELOG.md) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)
