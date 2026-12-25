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
  <a href="https://purejsimage.com/integrations/tiff/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/tiff">Source</a>
</p>

# Convert TIFF images and pages to PNG, JPEG or WebP

`@purejsimage/tiff` turns every image and page of a TIFF into a picture, and reads 16-bit and float values as the file stores them. It runs in Node.js 22 or newer and in browsers. It needs no native module.

## Installation

```sh
npm install @purejsimage/tiff
```

npm also installs [PureJsImage](https://www.npmjs.com/package/purejsimage) 0.30.0 or newer, below 1.0, and nothing else.

## Usage

Get a sample, or use your own file. This one is a microscope image of cell nuclei with 16-bit values.

```sh
curl -fsS https://purejsimage.com/demo-data/app/nuclei.tif -o nuclei.tif
```

Save this as `images.mjs` and run `node images.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { tiffToImages } from '@purejsimage/tiff'

for await (const { image, bytes, width, height, notes } of tiffToImages('nuclei.tif')) {
  await writeFile(`image-${image}.png`, bytes)
  console.log(`image ${image}: ${width} x ${height}`, notes)
}
```

```text
image 0: 696 x 520 [
  'Values from 142 to 1153 are shown as black to white. 1.9% of the samples lie outside.',
  '16 bits for each sample became 8.'
]
```

The images come one after another, so a scan with many pages does not fill the memory with pictures.

## Read the values

```js
import { openTiff } from '@purejsimage/tiff'

const tiff = await openTiff('nuclei.tif')
console.log(tiff.images) // [ { image: 0, width: 696, height: 520, type: 'uint16', channels: 1 } ]

const { data, width } = await tiff.values(0)
console.log(data.constructor.name, data.length) // Uint16Array 361920
console.log(data[10 * width + 5]) // the value at x 5, y 10
tiff.close()
```

`values` also takes a `region`, and tells you which value means "no data" in `components[0].missing`.

## Values that are not 8-bit

A screen shows 256 steps from black to white. A TIFF can hold 65,536 steps, or heights in meters.

- 8-bit gray and color images look the same as in the file.
- 16-bit color becomes a 16-bit PNG, or 8-bit in other formats.
- For other values, the 1st percentile of the picture becomes black and the 99th percentile becomes white. `notes` names both numbers.
- Two pictures made this way have different brightness. To compare them, set the same `range` for both: `toImage(0, { range: [0, 4095] })`.
- `palette: 'viridis'` shows values as colors.

## Calls

| Call | Result |
| --- | --- |
| `tiffToImages(input, options)` | One picture after another, with `image`. `images: [0, 2]` chooses some. |
| `openTiff(input, options)` | The open file. Call `close()` when you are done. |
| `tiff.images` | `image`, `width`, `height`, `type` and `channels`. `at` is the place in a stack, such as `{ z: 3, channel: 0 }`. |
| `tiff.toImage(image, options)` | `bytes`, `width`, `height`, `mimeType` and `notes`. Images start at 0. |
| `tiff.values(image, options)` | `data` as a typed array, with `width`, `height`, `sampleType` and `components`. |

`input` is a path in Node.js, a `File`, a `Blob`, bytes, or a `URL` object. A server must support byte ranges for a URL.

`toImage` takes `format` (`png`, `jpeg`, `webp` or `avif`), `width`, `height`, `region`, `range`, `palette`, `quality`, `maxBytes`, `background`, `signal` and the other fields of [`convert`](https://purejsimage.com/docs/api/convert/) in PureJsImage. Nothing is enlarged.

`openTiff` and `tiffToImages` also take `signal` and `limits`. For uploads, set `limits: { maxInputBytes: 50_000_000, maxPixels: 100_000_000 }`. A larger file does not open, and a larger image gives an error before it is read, also when you ask for a `region`. Without `limits`, large files are read in parts.

## What works

| Job | |
| --- | --- |
| Scans with many pages, also with black-and-white and color pages in one file | Yes |
| Uncompressed, LZW, Deflate, PackBits, JPEG, CCITT fax, Zstandard and LERC | Yes |
| 8, 16 and 32-bit integers, 16, 32 and 64-bit floats, BigTIFF, tiles | Yes |
| Stacks from ImageJ, OME-TIFF and Micro-Manager, and slides such as SVS | Yes. Each plane is one image. |
| Images with more than 4 channels, or 4 channels that are not colors | One channel for each picture. Set `component: 0`. |
| WebP or JPEG XL inside a TIFF | No. [PureJsImage](https://purejsimage.com/tiff/) reads some of them with an extra import. |
| Map coordinates of a GeoTIFF | No. Use [geotiff](https://www.npmjs.com/package/geotiff), or PureJsImage. |
| Write a TIFF | No. Use `convert(input, { format: 'tiff' })` from PureJsImage. |

## Browsers

```js
import { openTiff } from '@purejsimage/tiff'

const tiff = await openTiff(input.files[0])
const { bytes, mimeType } = await tiff.toImage(0, { width: 1200 })
img.src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
tiff.close()
```

## Size and memory

- The package is 25 kB. PureJsImage, its only dependency, takes 23 MB in `node_modules`.
- A browser loads 336 kB of compressed JavaScript for a color image, and 404 kB for 16-bit values.
- Peak memory of the Node.js process for fax scans of 1700 x 2200 pixels: 107 MiB for one page and 231 MiB for 500 pages. Measured with Node.js 26 and PureJsImage 0.30.0 on Linux.

## More

[TIFF in PureJsImage](https://purejsimage.com/tiff/) · [Changelog](https://github.com/PureJsImage/PureJsImage/blob/main/packages/tiff/CHANGELOG.md) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)
