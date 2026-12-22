<div align="center">

<h1>
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-1024.png">
      <source media="(prefers-reduced-motion: reduce)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-1024.png">
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/readme/purejsimage-accent-for-dark-1024.gif">
      <img src="https://purejsimage.com/assets/readme/purejsimage-accent-for-light-1024.gif" width="354" alt="PureJsImage">
    </picture>
  </a>
</h1>

<p><strong>Low-memory image processing in pure JavaScript</strong><br>
Resize photos in Node.js, browsers and AWS Lambda without native binaries.<br>
The same library reads microscopy, astronomy and satellite data in the browser.</p>

<p>
  <a href="https://www.npmjs.com/package/purejsimage"><img alt="npm version" src="https://img.shields.io/npm/v/purejsimage?logo=npm&amp;logoColor=white&amp;color=d52677&amp;labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/package.json"><img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_dependencies-0-0866cd?labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/purejsimage?color=6b57e8&amp;labelColor=262a3e"></a>
</p>

<p>
  <a href="https://purejsimage.com/docs/"><strong>Docs</strong></a> ·
  <a href="https://purejsimage.com/demo/"><strong>Demo</strong></a> ·
  <a href="https://purejsimage.com/tools/image-inspector/">Inspector</a> ·
  <a href="https://purejsimage.com/docs/api/">API</a> ·
  <a href="#formats">Formats</a> ·
  <a href="https://purejsimage.com/docs/agents.md">Agent guide</a>
</p>

<p align="center">
  <a href="https://purejsimage.com/astronomy/#galaxy"><img width="29.5%" src="https://purejsimage.com/assets/readme/hubble-galaxy.jpg" alt="Open the Whirlpool Galaxy in the FITS viewer"></a>
  <a href="https://purejsimage.com/scientific/ome-zarr-writing/?sample=leica#conversion-lab"><img width="20%" src="https://purejsimage.com/demo-data/scientific/leica/dendrites.webp" alt="Convert a Leica stack of dendrites to OME-Zarr"></a>
  <a href="https://purejsimage.com/geo/#satellite"><img width="30%" src="https://purejsimage.com/assets/readme/sentinel2-sf-bay.jpg" alt="Read a window of a Sentinel-2 scene over San Francisco Bay"></a>
</p>

<p>PureJsImage rendered these previews from <a href="https://purejsimage.com/astronomy/#galaxy">Hubble FITS</a>, <a href="https://purejsimage.com/scientific/ome-zarr-writing/?sample=leica#conversion-lab">Leica LIF</a> and <a href="https://purejsimage.com/geo/#satellite">Sentinel-2 GeoTIFF</a> files.</p>

<p><strong>We’re building one JavaScript library for every image format under the sun.</strong></p>

<!-- capabilities:readme-strip:start -->
<p>
  <a href="https://purejsimage.com/codecs/">14 image codecs</a> ·
  <a href="https://purejsimage.com/scientific-formats/">138&nbsp;scientific&nbsp;readers</a> ·
  <a href="https://purejsimage.com/geo/">36&nbsp;geographic&nbsp;raster&nbsp;readers</a> ·
  <a href="#space-and-satellite-images">Credits</a>
</p>
<!-- capabilities:readme-strip:end -->
</div>

<a id="installation"></a>

```sh
npm install purejsimage
```

Coding agents: `node_modules/purejsimage/AGENTS.md` is a short guide to the installed version.
The calls in this table need a version after 0.28.0.

| Job | Call | Guide |
| --- | --- | --- |
| [Inspect](#inspect-a-file): find out what a file is | `inspect` | [docs/inspect.md](docs/inspect.md) |
| [Convert](#make-a-thumbnail): new size, format or byte limit | `convert` | [docs/convert.md](docs/convert.md) |
| [Measure](#measure-objects-and-heights): count objects, read original values | `openImage`, `readPoint` | [docs/blocks.md](docs/blocks.md) |
| [View](#view-an-image): make a preview, zoom into a large file | `preview` | [docs/inspect.md](docs/inspect.md) |

[docs/index.md](docs/index.md) lists every block and option.

<a id="usage"></a>

## Make a thumbnail

Download the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg) as `galaxy.jpg`. Save this as `resize.mjs`:

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'

const small = await convert('galaxy.jpg', { format: 'webp', width: 480, maxBytes: 20_000 })
await writeFile('thumb.webp', small.bytes)
console.log(small.width, small.height) // 480 326
```

Run `node resize.mjs` with Node.js 22 or newer to get a **480 × 326** thumbnail of 20,000 bytes
or less. The [convert guide](docs/convert.md) shows how to fit the limits of an upload or a
model, make several files at once and use a page without a build step. From a shell, use
`npx purejsimage convert galaxy.jpg thumb.webp --width 480`.

<a id="make-a-jpeg-thumbnail"></a>

To filter, turn or draw, or for version 0.28.0, chain steps on a library with the codecs you need:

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

## Inspect a file

```js
import { inspect } from 'purejsimage'

const { status, format, image } = await inspect('galaxy.jpg')
console.log(status, format, image.width, image.height) // open JPEG 696 472
```

In a browser, pass a `File`, a `Blob` or a `URL`. From a shell, use `npx purejsimage inspect galaxy.jpg`.
The [online inspector](https://purejsimage.com/tools/image-inspector/) does the same without
uploading the file.

## Measure objects and heights

Find the bright cores of two galaxies. Save a picture of every step.

```js
import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const bright = openImage('galaxy.jpg').blur({ sigma: 1 }).threshold({ above: 200 })
const spots = bright.objects().keep({ area: { min: 20 } })
const [table, steps] = await Promise.all([spots.table(), spots.outline().look()])
console.log(table.rowCount) // 2
console.log(table.report)
await writeFile('steps.png', steps.bytes)
```

The report says what each step found and names likely mistakes.

Scientific files keep their original numbers and units. In this
[height map of a HeLa cell](https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf)
([Marxer et al.](https://doi.org/10.5281/zenodo.15789575), CC BY 4.0), one point is 7.81 nm higher
than the other.

```js
import { readPoint } from 'purejsimage/inspect'

const a = await readPoint('hela-z.gsf', { x: 144, y: 81 })
const b = await readPoint('hela-z.gsf', { x: 81, y: 144 })
console.log(((a.value - b.value) * 1e9).toFixed(2), 'nm') // 7.81 nm
```

[Move the two points on the scan](https://purejsimage.com/scientific/?sample=hela) or
[measure them with version 0.28.0](https://purejsimage.com/scientific/gsf/#cell).

## View an image

```js
import { writeFile } from 'node:fs/promises'
import { preview } from 'purejsimage/inspect'

const picture = await preview('hela-z.gsf', { width: 480, palette: 'viridis' })
await writeFile('surface.png', picture.bytes)
```

For files of several gigabytes, a browser can read only the visible part:
[zoom into a 2.12 GB slide](https://purejsimage.com/wsi/),
[open an OME-Zarr volume](https://purejsimage.com/ome-zarr/),
[read a window of a satellite image](https://purejsimage.com/geo/#satellite) or
[switch Hubble filters in a FITS file](https://purejsimage.com/astronomy/#galaxy).

## Formats

<!-- capabilities:readme-summary:start -->
| Kind | Formats | Examples |
| --- | ---: | --- |
| Ordinary images | 14, 13 with writing | JPEG, PNG, WebP, BMP, TIFF, GIF, ICO, JPEG 2000 / JP2, AVIF, JPEG XL, Radiance HDR / RGBE, QOI, Netpbm and PFM, TGA / TARGA |
| Scientific readers | 138 | FITS, DICOM Part 10 Image, OME-TIFF, Aperio SVS, Zeiss CZI, NIfTI-1/2, HDF5, Gwyddion Simple Field |
| Geographic raster readers | 36 | GeoTIFF, GeoZarr, Image plus world file, ENVI, Esri ASCII Grid, SRTM HGT, Classic NetCDF / CF, NetCDF-4 / CF |
<!-- capabilities:readme-summary:end -->

[All formats](https://github.com/PureJsImage/PureJsImage/blob/main/docs/formats.md) ·
[Support by codec](https://purejsimage.com/codecs/) · [As JSON](https://purejsimage.com/capabilities.json)

HEIC is experimental and read only. It needs a separate import and is never part of `allCodecs`.
HEIC files often carry HEVC video data that may be covered by patents. The MIT license grants no
third-party patent rights. Users and distributors, including commercial products, must evaluate
their own licensing obligations. [HEIC details](https://github.com/PureJsImage/PureJsImage/blob/main/docs/formats.md#heif-and-heic)

## Node.js and browser support

- Node.js 22 and newer. We test on 22, 24 and 26 and recommend 26.
- Current Chromium, Firefox and WebKit, with the same imports. `purejsimage/browser` is the explicit
  browser entry.
- The first-party TypeScript codecs have no runtime dependency tree, native addon or system executable.
- Many operations process rows, strips, tiles or regions to avoid source-sized RGBA buffers. Some
  need the full image.
- WASM accelerators are optional. You import and register them yourself. The default TypeScript path never loads them.
- Public APIs are before 1.0 and can still change.

[Speed and memory](https://purejsimage.com/performance/) ·
[Package size](https://github.com/PureJsImage/PureJsImage/blob/main/docs/performance-and-size.md#package-sizes)

## When to use another library

- **Sharp**: keep it if native binaries work in your deployment and speed matters most. It was
  fastest in our [12 MP JPEG test](https://purejsimage.com/blog/javascript-image-processing-benchmarks-2026/).
- **Jimp**: if you only need WebP, [add a format plugin](https://purejsimage.com/guides/jimp-webp/).
  In the same test PureJsImage used about half the peak process memory of Jimp.

## More examples

- **Web uploads** · [Fit a JPEG under 100 KB](https://purejsimage.com/recipes/upload.md) or [crop an avatar](https://purejsimage.com/resize-image-nodejs/#crop).
- **Server thumbnails** · [Run a Lambda handler locally](https://purejsimage.com/recipes/lambda.md).
- **Scientific data** · [Convert a Leica stack to OME-Zarr](https://purejsimage.com/scientific/ome-zarr-writing/?sample=leica#conversion-lab) or explore electron microscopy files in the [lab](https://lab.purejsimage.com/).
- **No build step** · [Compress a JPEG](https://purejsimage.com/recipes/html-jpeg.md), [measure heights](https://purejsimage.com/recipes/html-gsf.md) or [read a FITS cube](https://purejsimage.com/recipes/html-fits.md) in one HTML file.
- **All topics** · [Documentation](https://purejsimage.com/docs/) and the [guide index](https://github.com/PureJsImage/PureJsImage/blob/main/docs/README.md).

## Integrations

Each [integration](https://purejsimage.com/integrations/) installs PureJsImage automatically.

| Guide | Install |
| --- | --- |
| [Jimp · Read and write WebP](https://purejsimage.com/integrations/jimp-webp/) | `npm install jimp @purejsimage/jimp-webp` |
| [Express · Resize uploads](https://purejsimage.com/integrations/express/) | `npm install express @purejsimage/express` |
| [Uppy · Compress before upload](https://purejsimage.com/integrations/uppy/) | `npm install @uppy/core @purejsimage/uppy` |
| [Node-RED · Process images in a flow](https://purejsimage.com/integrations/node-red/) | `cd ~/.node-red && npm install @purejsimage/node-red` |
| [webpack · Limit JPEG size](https://purejsimage.com/integrations/webpack/) | `npm install -D webpack @purejsimage/webpack` |
| [Vite · Limit JPEG size](https://purejsimage.com/integrations/vite/) | `npm install -D vite @purejsimage/vite` |
| [Astro · Serve thumbnails](https://purejsimage.com/integrations/astro/) | `npm install astro @astrojs/node @purejsimage/astro` |

<a id="space-and-satellite-images"></a>

## Image credits

- Hubble images by NASA, ESA, S. Beckwith and the Hubble Heritage Team (STScI/AURA), and by Jeff
  Hester, Paul Scowen (ASU) and NASA/ESA. Cropped and color mapped.
- Dendrites from [Project007.lif](https://doi.org/10.5281/zenodo.6606445), © Peter Zentis, University
  of Cologne (2022), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). One plane, with more contrast.
- San Francisco Bay from Sentinel-2. Contains modified Copernicus Sentinel data 2024.

[Sources and changes](https://github.com/PureJsImage/PureJsImage/blob/main/docs/README.md#image-credits)

## Citation

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22087667.svg)](https://doi.org/10.5281/zenodo.22087667)
[How to cite PureJsImage](https://github.com/PureJsImage/PureJsImage/blob/main/docs/README.md#citation) ·
[RRID:SCR_028874](https://scicrunch.org/resolver/SCR_028874)

## Development

[Why I started building PureJsImage](https://ard.ninja/blog/2026-08-20-why-i-started-building-purejsimage/) ·
[Watch the story on YouTube](https://www.youtube.com/watch?v=zQfWFeMSOOI) (13 min)

First pull requests are welcome. [Run your first test](https://github.com/PureJsImage/PureJsImage/blob/main/CONTRIBUTING.md#your-first-change)
or [browse open issues](https://github.com/PureJsImage/PureJsImage/issues).
If PureJsImage helped you, please [star the repo](https://github.com/PureJsImage/PureJsImage)
and share what you built.

```sh
npm ci
npm run check
```

Read [CONTRIBUTING.md](https://github.com/PureJsImage/PureJsImage/blob/main/CONTRIBUTING.md) and the
[roadmap](https://github.com/PureJsImage/PureJsImage/blob/main/ROADMAP.md) before larger changes.

## Contributors

Thank you to everyone who has contributed to PureJsImage!

<p>
  <a href="https://github.com/a-r-d"><img src="https://avatars.githubusercontent.com/u/1312019?s=128" width="64" alt="@a-r-d"></a>
  <a href="https://github.com/zelonepair"><img src="https://avatars.githubusercontent.com/u/235005972?s=128" width="64" alt="@zelonepair"></a>
  <a href="https://github.com/rjhilgefort"><img src="https://avatars.githubusercontent.com/u/2034823?s=128" width="64" alt="@rjhilgefort"></a>
  <a href="https://github.com/flaviomartil"><img src="https://avatars.githubusercontent.com/u/60192455?s=128" width="64" alt="@flaviomartil"></a>
  <a href="https://github.com/Fepo-404"><img src="https://avatars.githubusercontent.com/u/258605098?s=128" width="64" alt="@Fepo-404"></a>
  <a href="https://github.com/amirplop"><img src="https://avatars.githubusercontent.com/u/96925769?s=128" width="64" alt="@amirplop"></a>
  <a href="https://github.com/Beehtrix"><img src="https://avatars.githubusercontent.com/u/26940511?s=128" width="64" alt="@Beehtrix"></a>
</p>

[See their contributions](https://github.com/PureJsImage/PureJsImage/graphs/contributors)

## License

[MIT](LICENSE). The HEIF/HEIC patent notice above is separate from the project license.

## Special thanks

Thanks to [Imazen](https://github.com/imazen) for the real-world image corpus used in compatibility
and (especially) TIFF validation.

Thanks to [PgRust](https://malisper.me/how-we-made-postgres-hundreds-of-times-faster-the-query-engine/) for inspiring me to do this work.
