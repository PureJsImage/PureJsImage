# PureJsImage documentation

PureJsImage resizes and converts images in JavaScript. You can use it in a browser or
deploy it on a server without installing native libraries. For a phone photo,
[make a square thumbnail](https://purejsimage.com/docs/) with a sample JPEG, or
[try the converter](https://purejsimage.com/demo/) with a photo from your device.

## Build an application

| Task | Where to start |
| --- | --- |
| Learn the library from the files in the package | [Inspect](inspect.md) · [Look closely](view.md) · [Convert](convert.md) · [Measure with blocks](blocks.md) · [Every block, option and format](index.md) |
| Give an agent sandbox or dev container the command without a network | [Offline install](offline-install.md) |
| Give an agent one file in a V8 isolate | [Isolate guide](isolates.md) |
| Draw a PDF page in a Cloudflare Worker | [Cloudflare guide](cloudflare-pdf-page.md) |
| Edit, draw on or animate an image | [Image pipeline](image-pipeline.md) with an example for each step |
| Resize, crop or convert a photo | [Node.js examples](https://purejsimage.com/resize-image-nodejs/) · [API reference](https://purejsimage.com/docs/api/) |
| Compress a browser upload | [Set a file size limit](https://purejsimage.com/compress-image-before-upload/) · [Run a Web Worker](browser-support.md) |
| Build a page that is one file | [Pass only the formats you need](browser-support.md#build-a-page-that-is-one-file) |
| Open a Photoshop file and its layers | [PSD guide](psd.md) |
| Work with pixels | [Canvas and raw buffers](https://purejsimage.com/raw-pixels/) · [Sample precision](native-precision.md) |
| Check a file format | [Format tables](formats.md) · [Read and write support](https://purejsimage.com/codecs/) · [Detailed checklists](codecs/) |
| Switch libraries | [From ImageScript](migrate-from-imagescript.md) · [From Jimp](https://purejsimage.com/guides/migrate-from-jimp/) · [From Sharp](https://purejsimage.com/guides/migrate-from-sharp/) |
| Read scientific images and maps | [Scientific formats](https://purejsimage.com/scientific-formats/) · [Geographic rasters](geo-architecture.md) · [OME-Zarr](scientific-ome-zarr.md) |
| Measure a region and verify a result | [Interactive examples](https://purejsimage.com/scientific/measurements/) · [CLI](https://purejsimage.com/cli/) · [Offline measurement jobs](measurement-jobs.md) · [Write a calibrated OME-Zarr stack](ome-zarr-stack.md) |

Browse [all guides](https://purejsimage.com/guides/) for framework integrations and
[the examples directory](../examples/) for projects you can run.

[Website](https://purejsimage.com/) · [YouTube explainers](https://www.youtube.com/playlist?list=PLBcQMC3bJffc) · [Integrations](https://purejsimage.com/integrations/) · [API in JSON](https://purejsimage.com/docs/index.json) · [Agent index](https://purejsimage.com/llms.txt) · [Full agent reference](https://purejsimage.com/llms-full.txt)

## Find a working example

- **Web uploads** · [Fit a JPEG under 100 KB](https://purejsimage.com/compress-image-before-upload/#try) or [crop an avatar](https://purejsimage.com/resize-image-nodejs/#crop) in your app.
- **Server thumbnails** · [Run a Lambda handler locally](https://purejsimage.com/recipes/lambda.md) or see [how a baseline JPEG resize can reuse memory](https://purejsimage.com/#memory-model).
- **Large images** · [Zoom into a 2.12 GB slide](https://purejsimage.com/wsi/) or [read a window of a satellite image](https://purejsimage.com/geo/#satellite).
- **Scientific data** · [Switch Hubble filters in a FITS file](https://purejsimage.com/astronomy/#galaxy) or [convert a Leica stack to OME-Zarr](https://purejsimage.com/scientific/ome-zarr-writing/?sample=leica#conversion-lab).
- **No build step** · [Compress a JPEG](https://purejsimage.com/recipes/html-jpeg.md), [measure GSF heights](https://purejsimage.com/recipes/html-gsf.md) or [read a FITS cube plane](https://purejsimage.com/recipes/html-fits.md) in one HTML file that loads PureJsImage from a CDN.

| Your input | Working example |
| --- | --- |
| Browser upload | [Set a JPEG byte limit](https://purejsimage.com/recipes/upload.md) · [Sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg) · [Starter project](https://github.com/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload) |
| Photos and Canvas | [Fix EXIF orientation](https://purejsimage.com/exif-orientation-test/) · [Save Canvas pixels as PNG](https://purejsimage.com/raw-pixels/) |
| React or server uploads | [React upload preview](https://purejsimage.com/guides/react-image-upload/) · [Express, Next.js and Workers endpoints](https://purejsimage.com/guides/image-endpoints/) |
| Website images | [Set a JPEG byte limit in webpack](https://purejsimage.com/guides/webpack-jpeg-budget/) · [Resize images in Nifra](https://purejsimage.com/guides/nifra/) |
| Server thumbnails | [Fit a photo inside 320 × 320](https://purejsimage.com/recipes/thumbnail.md) · [Set input limits](https://purejsimage.com/resize-image-nodejs/#buffer) · [Astro image service](https://purejsimage.com/guides/astro-image-service/) · [Deno and Supabase uploads](https://purejsimage.com/guides/deno-supabase/) |
| Automation | [Import a Node-RED flow to fit a JPEG under 100 KB](https://purejsimage.com/guides/node-red/) |
| Older PureJsImage versions | [Upgrade a Cloudflare Worker from 0.17.0](https://purejsimage.com/guides/upgrade-from-0-17/) |

For ImageScript, see the [migration guide](migrate-from-imagescript.md) and [watermark example](../examples/migrations/imagescript.ts).

See the [Jimp feature comparison](jimp-parity.md) for version differences and missing operations, or check [when to keep Sharp or Jimp](#when-to-use-another-library).
The [troubleshooting blog](https://purejsimage.com/blog/) includes a
[Lambda ZIP example](https://purejsimage.com/blog/sharp-aws-lambda/) you can test locally.

## Choose the API for your data

| API | Example |
| --- | --- |
| [Image codecs and processing](image-pipeline.md#ordinary-image-pipeline) | [Convert a transparent PNG to JPEG](https://purejsimage.com/blog/transparent-png-to-jpeg/). Register the input and output codecs. |
| [Scientific datasets](scientific-datasets.md#scientific-datasets) | [Measure a 7.81 nm height difference](https://purejsimage.com/scientific/gsf/#cell) from the original GSF samples. A reader does not imply a writer. |
| [Geographic rasters](scientific-datasets.md#geographic-rasters) | [Read a window of a satellite image](https://purejsimage.com/geo/#satellite) using a GeoTIFF reader. |

## When to use another library

- **Already using Sharp?** Keep it if native binaries work in your deployment and speed matters most.
  Sharp was fastest in our [12 MP JPEG test](https://purejsimage.com/blog/javascript-image-processing-benchmarks-2026/).
  If you need a JavaScript build, [port a Sharp preview](https://purejsimage.com/guides/migrate-from-sharp/).
- **Using Jimp?** If you only need WebP, [add a format plugin](https://purejsimage.com/guides/jimp-webp/).
  If large photos exhaust memory, try [moving the resize step](https://purejsimage.com/guides/migrate-from-jimp/).
  On the baseline JPEG in that test, PureJsImage used about half the peak process memory of Jimp.

## Node.js and browser support

PureJsImage supports Node.js 22 and newer. We recommend **Node.js 26 LTS** for new projects
and test on Node.js 22, 24 and 26. This repository uses Node.js 26.15.0 by default.
Run `nvm use` in a checkout to select it.

In modern browsers, [open a File or Blob](https://purejsimage.com/docs/browser/) with `purejsimage/browser`. We test in Chromium,
Firefox and WebKit. Public APIs are pre-1.0 and may still receive breaking refinements.

The first-party TypeScript codecs have no runtime dependency tree, native addon or system executable.
When the format and operation allow it, they process rows, strips, tiles or regions to avoid source-sized RGBA buffers.
[A baseline JPEG resize can reuse rows](https://purejsimage.com/#memory-model).
Progressive JPEGs retain coefficients between scans. Some operations need a full image.
[Benchmarks](https://purejsimage.com/performance/) check that the output is correct before reporting speed.

JPEG, PNG, WebP and resize WASM accelerators are optional.
You import and register them yourself. The default TypeScript path never loads them.
JPEG XL's native-channel API does not register it as a scientific reader.

[Install](../README.md#installation) · [JPEG XL tools](image-pipeline.md#jpeg-xl) · [Format tables](formats.md#supported-formats) ·
[Package size](performance-and-size.md#package-sizes) · [Benchmarks](performance-and-size.md#current-benchmark-snapshots) ·
[Development](../README.md#development) · [CI status](https://github.com/PureJsImage/PureJsImage/actions/workflows/ci.yml)

## Use the docs in an editor or agent

The [documentation index](https://purejsimage.com/docs/index.json) links each page to its Markdown file.
For a project using npm 0.28.0, use the [method signatures](https://purejsimage.com/docs/v/0.28.0/index.json)
or [download the full 0.28.0 method reference](https://purejsimage.com/docs/v/0.28.0/api.md).

### Get one example as Markdown

Use the [guide for AI agents](https://purejsimage.com/llms.txt) to check which examples work
with the npm package. Each of these includes the input, code, expected output and limits.

[Node.js thumbnail](https://purejsimage.com/recipes/thumbnail.md) · [Browser upload](https://purejsimage.com/recipes/upload.md) · [Lambda handler](https://purejsimage.com/recipes/lambda.md) · [Jimp avatar](https://purejsimage.com/recipes/jimp.md) · [Sharp preview](https://purejsimage.com/recipes/sharp.md)

## Check performance

See [speed, quality and memory measurements](https://purejsimage.com/performance/).
The [benchmark guide](../benchmark/README.md) explains how to reproduce them.
The [archive](benchmarks.md) covers earlier versions.
Follow the [Node 26 performance plan](node-26-improvements.md) to compare changes across runtimes.

## Work on the library

Start with the [contributing guide](../CONTRIBUTING.md), [architecture](architecture/project-spec.md)
and [roadmap](../ROADMAP.md). For a format change, edit the
[capability manifest](../capabilities/manifest.json) and run `npm run capabilities:generate`
to update the checklists and tables.

When changing the [website examples](../docs-astro/src/data/docs/), run `npm run build` and
`npm run docs:examples` from the repository root. The [documentation trials](evaluations/README.md)
test whether someone new can solve a problem with the published package.

## Image credits

Change the colors of the [Pillars of Creation](https://purejsimage.com/astronomy/#nebula),
[align three Hubble exposures](https://purejsimage.com/astronomy/hubble/)
or [extract a spectrum from a FITS cube](astronomy.md#try-a-fits-cube).

Hubble images by NASA, ESA, S. Beckwith and the Hubble Heritage Team (STScI/AURA),
and by Jeff Hester, Paul Scowen (ASU) and NASA/ESA. Cropped and color mapped.
[Sources and changes](../benchmark/astronomy/samples/SOURCES.md) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The dendrites preview shows one plane from [Project007.lif](https://doi.org/10.5281/zenodo.6606445),
© Peter Zentis, University of Cologne (2022), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
PureJsImage [extracted the first stack and adjusted the preview contrast](https://purejsimage.com/demo-data/scientific/leica/).

The San Francisco Bay image is a 1,440 × 960 pixel window of Sentinel-2 scene
`S2B_10SEG_20240627_0_L2A`, found with STAC and read over HTTP range requests.
See [how to read a satellite window](https://purejsimage.com/geo/#satellite) and the
[render script](../scripts/render-sentinel2-showcase.ts). Contains modified
Copernicus Sentinel data 2024.

## Citation

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22087667.svg)](https://doi.org/10.5281/zenodo.22087667)

Cite PureJsImage using [`CITATION.cff`](../CITATION.cff) and the
[project DOI](https://doi.org/10.5281/zenodo.22087667). For version 0.21.0,
use its [archived release](https://doi.org/10.5281/zenodo.25130571). The earlier
[0.16.0 archive](https://doi.org/10.5281/zenodo.22071815) has a separate DOI.

Research resource identifier · [PureJsImage (RRID:SCR_028874)](https://scicrunch.org/resolver/SCR_028874)
· [bio.tools entry](https://bio.tools/purejsimage)
