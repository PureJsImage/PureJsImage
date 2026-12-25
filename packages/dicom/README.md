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
  <a href="https://purejsimage.com/integrations/dicom/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/dicom">Source</a>
</p>

# Convert DICOM frames to PNG, JPEG or WebP

`@purejsimage/dicom` turns the frames of a DICOM file into pictures with the window center and width of the file, and reads the values in their unit, such as HU. It runs in Node.js 22 or newer and in browsers. It needs no native module.

This package is not for diagnosis.

## Installation

```sh
npm install @purejsimage/dicom
```

npm also installs [PureJsImage](https://www.npmjs.com/package/purejsimage) 0.30.0 or newer, below 1.0, and nothing else.

## Usage

Get a small sample, or use your own file. This one is a made-up CT slice.

```sh
curl -fsS https://purejsimage.com/demo-data/scientific/ct-phantom.dcm -o scan.dcm
```

Save this as `frames.mjs` and run `node frames.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { openDicom } from '@purejsimage/dicom'

const dicom = await openDicom('scan.dcm')
console.log(dicom.tags.Modality, dicom.unit, dicom.windows)

for (const { frame, width, height } of dicom.frames) {
  const { bytes, notes } = await dicom.toImage(frame)
  await writeFile(`frame-${frame}.png`, bytes)
  console.log(frame, `${width} x ${height}`, notes[0])
}

const { data } = await dicom.values(0, { region: { x: 73, y: 64, width: 4, height: 1 } })
console.log(data)
dicom.close()
```

```text
CT HU [ { center: 40, width: 400, function: 'LINEAR' } ]
0 128 x 128 Values from -160 to 239 HU are shown as black to white. This is the window of the file, with center 40 and width 400. 54.7% of the samples lie outside.
Float32Array(4) [ 0, 1000, 1000, 1000 ]
```

## Window center and width

A CT holds values from about -1000 to 3000 HU. A window says which of them become black, gray and white.

- `toImage(0)` uses the first window of the file, or the one of that frame. `notes` names it and says how many samples lie outside.
- `toImage(0, { window: { center: 600, width: 2800 } })` uses yours.
- `toImage(0, { range: [-160, 240] })` sets the values for black and white. `range: 'auto'` finds them in the picture.
- Without a window in the file, the range comes from the values. Two frames can then have different brightness.
- Your own `window` is always a straight line. A `SIGMOID` curve or a lookup table (VOI LUT) of the file is used when you set no window.

The limits follow the DICOM standard (PS3.3, C.11.2.1.2). `MONOCHROME1` files, where low values are white, come out right.

## Calls

| Call | Result |
| --- | --- |
| `dicomToImages(input, options)` | One picture after another, with `frame`. `frames: [0, 2]` chooses some. |
| `openDicom(input, options)` | The open file. Call `close()` when you are done. |
| `dicom.frames` | `frame`, `width`, `height`, and the `window` that `toImage` uses. |
| `dicom.windows`, `dicom.unit` | All windows of the file, and the unit of the values. |
| `dicom.tags` | Technical tags by their DICOM keyword. |
| `dicom.toImage(frame, options)` | `bytes`, `width`, `height`, `mimeType` and `notes`. Frames start at 0. |
| `dicom.values(frame, options)` | `data` as a typed array with slope and intercept applied. `stored: true` gives the numbers of the file. |

`input` is a path in Node.js, a `File`, a `Blob`, bytes, or a `URL` object. A server must support byte ranges for a URL.

`toImage` takes `window`, `format` (`png`, `jpeg`, `webp` or `avif`), `width`, `height`, `region`, `range`, `palette`, `quality`, `maxBytes`, `signal` and the other fields of [`convert`](https://purejsimage.com/docs/api/convert/) in PureJsImage. Nothing is enlarged.

`openDicom` and `dicomToImages` also take `signal` and `limits`. For uploads, set `limits: { maxInputBytes: 200_000_000, maxPixels: 20_000_000 }`. A larger file does not open, and a larger frame gives an error before it is read, also when you ask for a `region`. Without `limits`, large files are read in parts.

## Patient data

The package never returns the name, birth date or ID of a patient, or the date of a study. These are the tags it can give: `Modality`, `SOPClassUID`, `TransferSyntaxUID`, `Rows`, `Columns`, `NumberOfFrames`, `PhotometricInterpretation`, `SamplesPerPixel`, `BitsAllocated`, `BitsStored`, `RescaleSlope`, `RescaleIntercept`, `RescaleType`, `PixelSpacing`, `ImagePositionPatient` and `ImageOrientationPatient`.

Some files have a name written into the picture itself, often in ultrasound. The package does not find or remove it.

## What works

| Job | |
| --- | --- |
| Gray frames of CT, MR, X-ray, PET and others, with 8 or 16 bits | Yes |
| Uncompressed, RLE, JPEG with 8 bits, JPEG Lossless (1.2.840.10008.1.2.4.70), JPEG 2000 and HTJ2K | Yes |
| Color frames, such as most ultrasound: `RGB`, `YBR_FULL`, `YBR_FULL_422`, `YBR_ICT` and `YBR_RCT` with 8 bits, and `RGB` with 16 | Yes, with a PureJsImage newer than 0.30.0 |
| `PALETTE COLOR`, with the colors of the file | Yes, with a PureJsImage newer than 0.30.0 |
| A window of its own for each frame, a `SIGMOID` curve, a lookup table for the window (VOI LUT) | Yes, with a PureJsImage newer than 0.30.0 |
| JPEG-LS, JPEG with 12 bits, deflated and big endian files | No |
| Values with 32 bits, such as a radiotherapy dose | No |
| Many files as one volume | No. [PureJsImage](https://purejsimage.com/scientific-formats/) can join slices of a series. |
| Read other tags | No. Use [dicom-parser](https://www.npmjs.com/package/dicom-parser). |
| A viewer with tools to measure and scroll | No. Use [Cornerstone](https://www.cornerstonejs.org/) or [DWV](https://github.com/ivmartel/dwv). |

## Browsers

```js
import { openDicom } from '@purejsimage/dicom'

const dicom = await openDicom(input.files[0])
const { bytes, mimeType } = await dicom.toImage(0)
img.src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
dicom.close()
```

The file stays in the browser.

## Size and memory

- The package is 33 kB. PureJsImage, its only dependency, takes 23 MB in `node_modules`.
- A browser loads 345 kB of compressed JavaScript for the first picture.
- Peak memory of the Node.js process for a CT with 200 frames of 512 x 512 pixels (105 MB): 95 MiB for one frame and 150 MiB for all frames. Measured with Node.js 26 and PureJsImage 0.30.0 on Linux.

## More

[Scientific formats in PureJsImage](https://purejsimage.com/scientific-formats/) · [Changelog](https://github.com/PureJsImage/PureJsImage/blob/main/packages/dicom/CHANGELOG.md) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)
