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

<p>Find a <a href="https://purejsimage.com/copies/">cropped photo in a folder of PDFs</a>, <a href="docs/locate.md#compare-two-scans-or-photos">compare two scans</a>,<br>
or read the <a href="https://purejsimage.com/scientific/gsf/#cell">original values in a microscope image</a>.</p>

<p>
  <a href="https://www.npmjs.com/package/purejsimage"><img alt="npm version" src="https://img.shields.io/npm/v/purejsimage?logo=npm&amp;logoColor=white&amp;color=d52677&amp;labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/package.json"><img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_dependencies-0-0866cd?labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/purejsimage?color=6b57e8&amp;labelColor=262a3e"></a>
</p>

<p>
  <a href="https://purejsimage.com/docs/"><strong>Docs</strong></a> · <a href="https://purejsimage.com/demo/"><strong>Demo</strong></a> · <a href="https://purejsimage.com/tools/image-inspector/">Inspector</a> ·
  <a href="https://purejsimage.com/docs/api/">API</a> · <a href="https://purejsimage.com/docs/agents.md">Agent guide</a> · <a href="https://github.com/PureJsImage/skills">Agent skills</a><br>
  <a href="#supported-formats">Formats</a> · <a href="#performance">Performance</a> · <a href="#components">Components</a> ·
  <a href="#guides-and-examples">Guides</a> · <a href="#integrations">Integrations</a> · <a href="#research-references">References</a> · <a href="#citation">Citation</a>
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
  <a href="https://purejsimage.com/codecs/">15 image codecs</a> ·
  <a href="https://purejsimage.com/scientific-formats/">140&nbsp;scientific&nbsp;readers</a> ·
  <a href="https://purejsimage.com/geo/">36&nbsp;geographic&nbsp;raster&nbsp;readers</a> ·
  <a href="#space-and-satellite-images">Credits</a>
</p>
<!-- capabilities:readme-strip:end -->
</div>

<a id="installation"></a>

```sh
npm install purejsimage
```

**Using a coding agent?** [Give it one line](#quickstart-with-agents) that points to `AGENTS.md` in the package.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'

const photo = await convert('photo.jpg', { format: 'webp', width: 1024, maxBytes: 100_000 })
await writeFile('photo.webp', photo.bytes)
// The report gives the size, the quality and what the new file lost.
console.log(photo.report)
```

Working in a memory-constrained environment? To resize a JPEG to JPEG or a PNG to PNG, use `explainConvert` to estimate buffer requirements before decoding and `maxManagedBytes` to enforce a budget.
[Try an 8 MiB resize](https://purejsimage.com/tools/image-memory-calculator/#live) · [Memory by runtime](https://purejsimage.com/benchmarks/memory/) · [Memory guide](docs/image-memory.md)

[More about `convert`](docs/convert.md) · [In the browser](docs/convert.md#in-a-browser) · [All guides](#guides-and-examples)

<a id="usage"></a>

## Start here

| You want to | Read | Try it online |
| --- | --- | --- |
| Resize, crop or convert | [Convert](docs/convert.md) · [Thumbnails](https://purejsimage.com/resize-image-nodejs/) | [Converter](https://purejsimage.com/convert/) |
| Identify a file and read values | [Inspect](docs/inspect.md) | [Inspector](https://purejsimage.com/tools/image-inspector/) |
| Draw PDF pages and read words | [`openPdfPages`](https://github.com/PureJsImage/PureJsImage/blob/main/docs/draw-pdf-pages.md) | [PDF](https://purejsimage.com/pdf/) |
| Check an answer against its page in a PDF | [`cite`](docs/cite.md) · [scans](https://purejsimage.com/guides/read-scanned-pdf/) · [many reports](docs/evidence.md) | [Check a citation](https://purejsimage.com/cite/) |
| Find copies or crops | [`findCopies`](docs/find-copies.md) · [`locate`](docs/locate.md) | [Find copies](https://purejsimage.com/copies/) |
| Compare pictures, folders or PDFs | [Compare](docs/compare.md) | [What changed](https://purejsimage.com/compare/) |
| Show a picture to a model | [`openView`](docs/view.md) | [What a model sees](https://purejsimage.com/view/) |
| Count and measure objects | [Blocks](docs/blocks.md) | [Playground](https://purejsimage.com/playground/) |
| Crop, draw or animate | [Image pipeline](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md) | [Save Canvas pixels as PNG](https://purejsimage.com/raw-pixels/) |
| Zoom into a large file | [Large images](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#viewing-large-images) | [2.12 GB slide](https://purejsimage.com/wsi/) · [OME-Zarr volume](https://purejsimage.com/ome-zarr/) |
| Read microscopy or astronomy data | [Scientific images](https://purejsimage.com/docs/science/) | [Explorer](https://purejsimage.com/scientific/) · [Hubble in FITS](https://purejsimage.com/astronomy/#galaxy) |
| Read medical images | [DICOM and NIfTI](https://purejsimage.com/docs/medical-images/) | [Explorer](https://purejsimage.com/scientific/) |
| Read satellite images and maps | [GeoTIFF](https://purejsimage.com/docs/maps/) | [Sentinel-2 window](https://purejsimage.com/geo/#satellite) |

`inspect`, `convert`, blocks and `AGENTS.md` need version 0.29.0 or newer. These need version 0.30.0 or newer:

- `findCopies`, `locate` and `openImage(after).compare({ with: before, align: 'auto' })`
- `openView`, or `npx purejsimage view photo.jpg`
- `openPdfPages` from `purejsimage/pdf-pages`, for whole PDF pages and their words

`cite` from `purejsimage/cite` needs 0.31.0 or newer. Comparing folders or PDFs needs version 0.32.0 or newer.

[Every option in one page](docs/index.md)

## Quickstart with agents

Install the library, or check an existing project with `npm ls purejsimage`. Then copy this line into its `AGENTS.md` or `CLAUDE.md`:

```text
For images, use purejsimage and read node_modules/purejsimage/AGENTS.md first.
```

With version 0.31.0 or newer, `npx purejsimage setup` adds it.

In our test, agents ran PureJsImage in 39 of 40 attempts with this line, and in 12 of 40 when it was only installed.

Then give your agent a task:

```text
Make an upright WebP copy of each photo in photos/, at most 1024 pixels wide and 100,000 bytes.
Keep the originals. List the new sizes and every photo that failed.
```

Optional [skills](https://purejsimage.com/docs/agents/#skill) cover photos, scientific files, image comparisons and PDFs:

```sh
npx skills add PureJsImage/skills
```

<details>
<summary>A prompt with links to the guides</summary>

```text
Use purejsimage for the images in this project. If "npm ls purejsimage" shows 0.29.0 or newer,
start with node_modules/purejsimage/AGENTS.md. Then read the guide for the task:

- Web images and uploads: https://purejsimage.com/docs/convert.md
- Find, compare, PDF: https://purejsimage.com/docs/find-and-compare.md
- Microscopy and astronomy: https://purejsimage.com/docs/science.md
- Medical images: https://purejsimage.com/docs/medical-images.md
- Satellite images and maps: https://purejsimage.com/docs/maps.md
- Everything else: https://purejsimage.com/docs/agents.md

My task:
```

</details>

### Benchmarked with a coding agent

Claude Sonnet 5.6 tried 60 image tasks, twice each. A script checked every answer. We wrote the tasks and used
[build `f7d799040`](https://github.com/PureJsImage/PureJsImage/commit/f7d799040) of PureJsImage.

| Right answers | Common image tools | With PureJsImage |
| --- | ---: | ---: |
| Web pictures and phone photos | 60% | 100% |
| Several steps on one set of files | 70% | 95% |
| Scientific files | 85% | 100% |
| Requests that the files cannot answer | 100% | 95% |
| Find, compare and read pictures | 95% | 100% |
| Recorded cost for each right answer | $0.29 | $0.25 |

We repeated an attempt once after a timeout. The cost of timeouts is not recorded. [Every task, the method and its limits](https://purejsimage.com/agent-benchmarks/)

## Supported formats

<!-- capabilities:readme-formats:start -->
PureJsImage reads **15 image formats** and writes 13 of them. It also has **140 scientific readers** and **36 geographic raster readers**. All of them are TypeScript code in this repository. None needs a native binary.

| Group | Count | Formats |
| --- | ---: | --- |
| [Web images](#image-codecs) | 6 | JPEG, PNG, WebP, AVIF, JPEG XL, GIF |
| [Other image formats](#image-codecs) | 9 | BMP, TIFF, ICO, JPEG 2000 / JP2, PSD / PSB, Radiance HDR / RGBE, QOI, Netpbm and PFM, TGA / TARGA |
| [Experimental](#image-codecs) | 1 | HEIF / HEIC |
| [Common raster and whole-slide](https://purejsimage.com/scientific-formats/#common-raster-whole-slide) | 27 | DNG, OpenEXR, PNG, JPEG, WebP, BMP, JPEG 2000 / JP2, TIFF, OME-TIFF, OME-Zarr, Aperio SVS, Imaris IMS, Leica LIF, Nikon ND2, Zeiss CZI, Hamamatsu NDPI, BigDataViewer HDF5, Zeiss LSM, Leica SCN, FLIR radiometric JPEG, ScanImage TIFF, Philips TIFF, Micro-Manager multipage TIFF, DeltaVision DV, Olympus OIR, Ventana BIF, MIRAX MRXS |
| [Electron microscopy](https://purejsimage.com/scientific-formats/#electron-microscopy) | 22 | Gatan DigitalMicrograph, FEI/Thermo TIA SER, FEI/Thermo TIA EMI, NCEM EMD 0.2, FEI/Thermo Velox EMD, Delmic Odemis HDF5, HyperSpy HSpy, HyperSpy ZSpy, Oxford H5OINA, Oxford EBSP, Cryo-EM EER, EMPAD XML + RAW, EDAX TEAM / Genesis, FEI / Thermo MLA xpoints, Bruker BCF, NanoMegas ASTAR blockfile, Quantum Detectors Merlin MIB, Phenom ELID EDS, SEMPER UNF, TVIPS recording, Panta Rhei PRZ, Dectris ARINA |
| [AFM, SPM, and surface metrology](https://purejsimage.com/scientific-formats/#afm-spm-surface-metrology) | 24 | Gwyddion Simple Field, Nanonis SXM, Igor Binary Wave v5, Digital Surf SUR/PRO, X3P surface exchange, Nanonis 3DS, Gwyddion GWY, Bruker NanoScope raw images, Nanosurf NID, JPK image TIFF, Zygo MetroPro DAT, Alicona AL3D, BCR float heights, FRT MicroProf, NT-MDT scanned height, Molecular Imaging MI, Wyko OPD, Sensofar PLU, Sensofar PLU-X, Keyence VK3, VK4 and VK6, ISO 25178 SDF, Zygo DATX, Olympus LEXT, Bruker OPDx |
| [Medical and volume interchange](https://purejsimage.com/scientific-formats/#medical-volume-interchange) | 17 | MRC/CCP4, NRRD, MetaImage MHD/MHA, NIfTI-1/2, DICOM Part 10 Image, FreeSurfer MGH / MGZ, AFNI HEAD + BRIK, MINC2, VASP CHGCAR, XCrySDen XSF, OpenDX, VTK XML ImageData, Philips PAR + REC, SEG-Y, DSN6 / BRIX, Gaussian Cube, MINC1 stored voxels |
| [Astronomy](https://purejsimage.com/scientific-formats/#astronomy) | 8 | FITS, ASDF, XISF, Astronomy Zarr, NASA PDS4, NASA PDS3, VICAR, USGS ISIS3 |
| [Weather, radar and satellite](https://purejsimage.com/scientific-formats/#weather-radar-satellite) | 5 | ODIM_H5 radar, GRIB2, NEXRAD Level II, Sentinel-1 SAFE, GRIB edition 1 |
| [Spectroscopy and detector interchange](https://purejsimage.com/scientific-formats/#spectroscopy-detector-interchange) | 27 | ENVI, CBF/imgCIF, Lispix RPL/RAW, EMSA/MAS spectrum, Tofwerk fibTOF, imzML + IBD, EIGER NXmx, ESRF EDF, ADSC SMV, Becker & Hickl SDT, Princeton Instruments SPE 3, PicoQuant PTU, Andor SIF, Prophesee EVT3, MAR345, Bruker SFRM, Renishaw WiRE WDF, ANG/CTF orientation map, HORIBA Jobin Yvon LabSpec XML, TriVista spectra, Bruker SPX, Hamamatsu streak camera IMG, KappaCCD KCD, GE ADEPT detector, FIT2D array, FIT2D mask, MPA coincidence map |
| [Raw numeric interchange](https://purejsimage.com/scientific-formats/#raw-numeric-interchange) | 10 | HDF5, NumPy NPZ, NetCDF-4, NeXus NXdata, MATLAB v7.3, MATLAB Level 5, N5, Neuroglancer precomputed, Zarr, NumPy NPY |
| [Geographic rasters](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#geographic-rasters) | 36 | GeoTIFF, GeoZarr, Image plus world file, ENVI, Esri ASCII Grid, SRTM HGT, Classic NetCDF / CF, NetCDF-4 / CF, Golden Software Surfer, GRASS ASCII Grid, GXF, ISG geoid grid, Leveller, Terragen, Japanese DEM, NRCan BYN, NOAA GTX, NTv2, Raster Matrix Format, ERDAS IMAGINE, Bathymetric Attributed Grid, National Imagery Transmission Format, PCIDSK, BSB, EHdr, ER Mapper, ERDAS LAN, PCRaster, FARSITE LCP, Northwood GRC, Northwood GRD, Vaisala IRIS CAPPI, USGS DEM, DTED Level 0, Sentinel-2 Level-2A SAFE, Landsat Collection 2 Level-2 |

The first three rows are codecs for the [image pipeline](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#ordinary-image-pipeline). The next 8 are [scientific readers](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#scientific-datasets) that return the original numeric samples. The last row uses the [geographic API](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#geographic-rasters). A format can appear in more than one row, so the counts do not add up to a number of unique formats.

<a id="stable-ordinary-codecs"></a>
<a id="experimental-codecs"></a>

### Image codecs

| Format | Read | Write | Animation | Optional WASM |
| --- | --- | --- | --- | --- |
| [JPEG](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpeg-codec-support.md) | Yes | Yes | No | [Baseline and progressive read; baseline write](https://purejsimage.com/api/#wasm-acceleration) |
| [PNG](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/png-codec-support.md) | Yes | Yes | Yes | [8-bit read/write](https://purejsimage.com/api/#wasm-acceleration) |
| [WebP](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/webp-codec-support.md) | Yes | Yes | Yes | [Lossy decode; lossless steps](https://purejsimage.com/api/#wasm-acceleration) |
| [AVIF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/avif-codec-support.md) | Yes | Yes | Yes | [Selected 8-bit and 10-bit still decode](https://purejsimage.com/api/#wasm-acceleration) |
| [JPEG XL](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpegxl-codec-support.md) | Yes | Yes | Separate API | No |
| [GIF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/gif-codec-support.md) | Yes | Yes | Yes | No |
| [BMP](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/bmp-codec-support.md) | Yes | Yes | No | No |
| [TIFF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/tiff-codec-support.md) | Yes | Yes | No | No |
| [ICO](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/ico-codec-support.md) | Yes | Yes | No | No |
| [JPEG 2000 / JP2](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpeg2000-codec-support.md) | Yes | No | No | No |
| [PSD / PSB](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/psd-codec-support.md) | Yes | No | No | No |
| [Radiance HDR / RGBE](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/hdr-codec-support.md) | Yes | Yes | No | No |
| [QOI](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/qoi-codec-support.md) | Yes | Yes | No | No |
| [Netpbm and PFM](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/netpbm-codec-support.md) | Yes | Yes | No | No |
| [TGA / TARGA](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/tga-codec-support.md) | Yes | Yes | No | No |
| [HEIF / HEIC (experimental)](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/heif-codec-support.md) | Yes | No | Read only | No |

Click a format for its full support list, or see the [codec support matrix](https://purejsimage.com/codecs/). Read and write cover the cases listed there. Experimental codecs need a separate import and are excluded from `allCodecs`.

WASM is optional and covers only the work shown. Everything else runs in TypeScript. A separate accelerator runs Lanczos 3 and box downscaling for 8-bit RGB and RGBA. [Setup, supported cases and fallback behavior](https://purejsimage.com/api/#wasm-acceleration).

<details>
<summary>What each image codec covers</summary>

- **[JPEG](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpeg-codec-support.md):** 8-bit baseline and progressive, grayscale, RGB and CMYK. Supports lossless turns and aligned crops on grayscale and YCbCr. Gain maps use the HDR API.
- **[PNG](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/png-codec-support.md):** 1–16-bit PNG and APNG decode. Still and animated 8/16-bit grayscale, RGB and RGBA output. Exact still palettes and optional color reduction for 8-bit PNG and APNG.
- **[WebP](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/webp-codec-support.md):** Static and animated lossy, lossless and near-lossless output with alpha. Optional low-memory lossy encoding.
- **[AVIF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/avif-codec-support.md):** Reads 8/10/12-bit stills, spatial layers and supported animations. Writes stills, grids and animations. Use purejsimage/hdr for PQ and HLG output.
- **[JPEG XL](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpegxl-codec-support.md):** Lossless and lossy stills, exact JPEG recovery, native precision and HDR gain maps. Separate animation APIs with experimental lossy writing.
- **[GIF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/gif-codec-support.md):** Any frame or every animated frame; static and animated output with 256-color palettes.
- **[BMP](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/bmp-codec-support.md):** Common Windows/OS2 and palette/RLE inputs; 24-bit RGB or 32-bit RGBA output.
- **[TIFF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/tiff-codec-support.md):** Classic TIFF/BigTIFF, strips, tiles and pages. Scientific, OME and whole-slide APIs are separate.
- **[ICO](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/ico-codec-support.md):** One selected PNG or DIB icon on read; multi-size icon output. No CUR.
- **[JPEG 2000 / JP2](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/jpeg2000-codec-support.md):** Static JP2, JPH and raw HTJ2K, 1-16 bits. No JPX or encoding.
- **[PSD / PSB](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/psd-codec-support.md):** The finished picture and each layer of Photoshop files. Read only.
- **[Radiance HDR / RGBE](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/hdr-codec-support.md):** RGBE decode to float32 RGB and RGBE output. No XYZE.
- **[QOI](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/qoi-codec-support.md):** QOI v1 RGB/RGBA still images.
- **[Netpbm and PFM](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/netpbm-codec-support.md):** PBM, PGM, PPM, PAM and float32 PFM; one image per file.
- **[TGA / TARGA](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/tga-codec-support.md):** Palette, grayscale and RGB/RGBA inputs, including RLE; RGB/RGBA output.
- **[HEIF / HEIC (experimental)](https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/heif-codec-support.md):** Opt-in stills, thumbnails and selected HEVC sequences. Patent notice below.

</details>
<!-- capabilities:readme-formats:end -->

### HEIF and HEIC

HEIC is experimental and read only. It needs a separate import and is never part of `allCodecs`.
HEIC files often carry HEVC video data that may be covered by patents. The MIT license grants no
third-party patent rights. Users and distributors, including commercial products, must evaluate
their own licensing obligations. [HEIC details](https://github.com/PureJsImage/PureJsImage/blob/main/docs/formats.md#heif-and-heic)

<!-- geo-capabilities:readme:start -->
<!-- Generated from capabilities/geo-manifest.json. Do not edit directly. -->
### Geographic rasters

<details>
<summary>Which geographic formats read remote files, regions, overviews and other projections</summary>

| Format | Local | Remote | Region | Multiscale | Reprojection |
| --- | --- | --- | --- | --- | --- |
| GeoTIFF | Yes | Yes | Yes | Yes | Yes |
| COG behavior | Yes | Yes | Yes | Yes | Yes |
| GeoZarr | Yes | Yes | Yes | Yes | Yes |
| Image plus world file | Yes | Yes | Limited | No | Yes |
| ENVI | Yes | Limited | Yes | No | Yes |
| Esri ASCII Grid | Yes | Limited | Limited | No | Limited |
| SRTM HGT | Yes | Limited | Yes | No | Yes |
| Classic NetCDF / CF | Yes | Yes | Yes | No | Limited |
| NetCDF-4 / CF | Yes | Limited | Yes | No | No |
| Golden Software Surfer | Yes | Limited | Yes | No | No |
| GRASS ASCII Grid | Yes | Limited | Yes | No | No |
| GXF | Yes | Limited | Yes | No | No |
| ISG geoid grid | Yes | Limited | Yes | No | No |
| Leveller | Yes | Limited | Yes | No | No |
| Terragen | Yes | Limited | Yes | No | No |
| Japanese DEM | Yes | Limited | Yes | No | Limited |
| NRCan BYN | Yes | Limited | Yes | No | No |
| NOAA GTX | Yes | Limited | Yes | No | No |
| NTv2 | Yes | Limited | Yes | No | No |
| Raster Matrix Format | Yes | Limited | Yes | No | No |
| ERDAS IMAGINE | Yes | Limited | Yes | No | No |
| Bathymetric Attributed Grid | Yes | Limited | Yes | No | No |
| National Imagery Transmission Format | Yes | Limited | Yes | No | No |
| PCIDSK | Yes | Limited | Yes | No | No |
| BSB | Yes | Limited | Yes | No | No |
| EHdr | Yes | Yes | Yes | No | No |
| ER Mapper | Yes | Yes | Yes | No | No |
| ERDAS LAN | Yes | Yes | Yes | No | No |
| PCRaster | Yes | Yes | Yes | No | No |
| FARSITE LCP | Yes | Yes | Yes | No | No |
| Northwood GRC | Yes | Limited | Yes | No | No |
| Northwood GRD | Yes | Yes | Yes | No | No |
| Vaisala IRIS CAPPI | Yes | Limited | Yes | No | No |
| USGS DEM | Yes | Limited | Yes | No | No |
| DTED Level 0 | Yes | Limited | Yes | No | Limited |
| Sentinel-2 Level-2A SAFE | Limited | Limited | Limited | No | Limited |
| Landsat Collection 2 Level-2 | Limited | Limited | Limited | No | Limited |

“Limited” means that the feature works and is tested on a small set of files.

</details>

The geographic formats are read only. [Every feature and its tests](https://github.com/PureJsImage/PureJsImage/blob/main/docs/generated/geo-compatibility.md) · [Support as JSON](https://purejsimage.com/geo-capabilities.json)
<!-- geo-capabilities:readme:end -->

## Performance

<!-- documentation:performance:start -->
<!-- Generated by scripts/render-documentation.ts. Do not edit this block. -->
Each cell has the median time and the peak memory of the whole process. Lower is better for both.

| Job | PureJsImage | With optional WASM | Sharp (native) | Jimp |
| --- | ---: | ---: | ---: | ---: |
| 12 MP JPEG to a 1200 px JPEG | 404 ms<br>114 MiB | 163 ms<br>109 MiB | 68 ms<br>137 MiB | 740 ms<br>244 MiB |
| 12 MP progressive JPEG to a 1200 px JPEG | 563 ms<br>147 MiB | 242 ms<br>145 MiB | 176 ms<br>203 MiB | 921 ms<br>266 MiB |
| 12 MP PNG to a 1000 px PNG | 248 ms<br>121 MiB | 206 ms<br>149 MiB | 288 ms<br>185 MiB | 630 ms<br>405 MiB |
| 100 MP PNG to a 1000 px PNG | 750 ms<br>147 MiB | 621 ms<br>136 MiB | 716 ms<br>200 MiB | 1,833 ms<br>886 MiB |
| 3.2 MP WebP to an 800 px JPEG | 235 ms<br>101 MiB | 93 ms<br>99 MiB | 68 ms<br>127 MiB | Unsupported |
| 1 MP AVIF to an 800 px JPEG | 226 ms<br>122 MiB | 76 ms<br>111 MiB | 55 ms<br>143 MiB | Unsupported |
| 12 MP TIFF to a 1000 px JPEG | 55 ms<br>134 MiB | 30 ms<br>134 MiB | 38 ms<br>191 MiB | 506 ms<br>265 MiB |

Recorded on 2026-12-16 with PureJsImage 0.24.0, Sharp 0.35.5, Jimp 2.3.1 and Node.js 26.15.0 on Linux, AMD EPYC 9V74 80-Core Processor. Sharp runs native code. PureJsImage and Sharp resize with Lanczos 3, Jimp with bilinear. Every output was checked before its time counted. [Full report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/results/public/web-codecs-2026-12-16T14-28-28-436Z.json)

<details open>
<summary><strong>Time for each job and library, lower is better</strong></summary>

<a href="https://purejsimage.com/performance/#web-codec-benchmarks">
  <img src="https://purejsimage.com/assets/readme/web-codec-speed.svg" alt="Chart: Time for each job and library, lower is better" width="100%">
</a>

</details>

<details open>
<summary><strong>Peak memory for each job and library, lower is better</strong></summary>

<a href="https://purejsimage.com/performance/#web-codec-benchmarks">
  <img src="https://purejsimage.com/assets/readme/web-codec-memory.svg" alt="Chart: Peak memory for each job and library, lower is better" width="100%">
</a>

</details>
<!-- documentation:performance:end -->

| Benchmarks | Links |
| --- | --- |
| Charts | [Web codecs, GIF and scientific readers](https://purejsimage.com/performance/) · [Encoder quality](https://purejsimage.com/quality/) |
| Methods | [Benchmark guide](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/README.md) · [Uploads, screenshots and browsers](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/ordinary/README.md) · [How reads are tracked](https://github.com/PureJsImage/PureJsImage/blob/main/docs/execution-evidence.md) |
| Results | [All dated results](https://github.com/PureJsImage/PureJsImage/tree/main/benchmark/results) · [Pinned test images](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/corpus/manifest.json) · [Archive](https://github.com/PureJsImage/PureJsImage/blob/main/docs/benchmarks.md) |
| Comparisons | [Five JavaScript libraries](https://purejsimage.com/blog/javascript-image-processing-benchmarks-2026/) · [TIFF libraries](https://purejsimage.com/tiff-comparison/) · [Jimp features](https://github.com/PureJsImage/PureJsImage/blob/main/docs/jimp-parity.md) |

## Components

<!-- package-metrics:components:start -->
<!-- Generated by scripts/render-package-metrics.ts. Do not edit this block. -->
Import only what you use. Sizes are for one import on its own, bundled for browsers.

### Read, convert and measure

| Component | Import | What it is for | Minified | gzip |
| --- | --- | --- | ---: | ---: |
| [Core](https://github.com/PureJsImage/PureJsImage/blob/main/docs/index.md) | `purejsimage` | `inspect`, `convert`, `openImage`, `run` and `createImageLibrary` | 110.9&nbsp;KiB | 45.9&nbsp;KiB |
| [Convert](https://github.com/PureJsImage/PureJsImage/blob/main/docs/convert.md) | `purejsimage/convert` | A new size, format or byte limit in one call | 48.5&nbsp;KiB | 23.1&nbsp;KiB |
| [Blocks](https://github.com/PureJsImage/PureJsImage/blob/main/docs/blocks.md) | `purejsimage/blocks` | Find, count, measure and draw objects | 103.2&nbsp;KiB | 42.7&nbsp;KiB |
| [Operations](https://github.com/PureJsImage/PureJsImage/blob/main/docs/operations-and-extensions.md) | `purejsimage/operations` | Descriptions of each operation, and your own | 47.9&nbsp;KiB | 13.6&nbsp;KiB |

### Edit and encode images

| Component | Import | What it is for | Minified | gzip |
| --- | --- | --- | ---: | ---: |
| [Web codecs](https://github.com/PureJsImage/PureJsImage/blob/main/docs/formats.md#image-codecs) | `purejsimage/codecs/web` | JPEG, PNG, WebP and AVIF. Each one has its own import too | 946.8&nbsp;KiB | 364.5&nbsp;KiB |
| [All stable codecs](https://github.com/PureJsImage/PureJsImage/blob/main/docs/formats.md#image-codecs) | `purejsimage/codecs/all` | Every codec in the table above except HEIC | 1848.3&nbsp;KiB | 675.7&nbsp;KiB |
| [Web Worker](https://github.com/PureJsImage/PureJsImage/blob/main/docs/browser-support.md#run-a-thumbnail-in-a-web-worker) | `purejsimage/worker` | Resize and encode away from the page | 92.0&nbsp;KiB | 34.5&nbsp;KiB |
| [Byte limits](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#fit-a-file-under-a-byte-limit) | `purejsimage/encode-to-size` | JPEG and WebP files under a size you choose | 83.0&nbsp;KiB | 31.5&nbsp;KiB |
| [Several sizes](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#make-several-sizes-from-one-upload) | `purejsimage/variants` | Many outputs from one read of the source | 75.9&nbsp;KiB | 28.4&nbsp;KiB |
| [Smart crop](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#pick-a-crop-or-trim-transparent-borders) | `purejsimage/smart-crop` | Pick a crop or trim transparent borders | 20.8&nbsp;KiB | 8.3&nbsp;KiB |
| [Text](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#add-text) | `purejsimage/text` | Draw text with a TrueType font | 42.7&nbsp;KiB | 18.2&nbsp;KiB |
| [HDR](https://github.com/PureJsImage/PureJsImage/blob/main/docs/hdr-surgery.md) | `purejsimage/hdr` | Gain maps, PQ and HLG output | 697.1&nbsp;KiB | 266.2&nbsp;KiB |
| [JPEG XL tools](https://github.com/PureJsImage/PureJsImage/blob/main/docs/jpeg-xl.md) | `purejsimage/jpegxl` | Exact JPEG recovery, 16-bit data and progressive reading | 758.6&nbsp;KiB | 262.1&nbsp;KiB |

### Science and maps

| Component | Import | What it is for | Minified | gzip |
| --- | --- | --- | ---: | ---: |
| [Scientific datasets](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#scientific-datasets) | `purejsimage/scientific` | Original values with axes and units | 281.9&nbsp;KiB | 96.3&nbsp;KiB |
| [All scientific readers](https://purejsimage.com/scientific-formats/) | `purejsimage/scientific/readers/all` | Every scientific format. Each one has its own import too | 2311.6&nbsp;KiB | 761.7&nbsp;KiB |
| [OME-Zarr writer](https://github.com/PureJsImage/PureJsImage/blob/main/docs/ome-zarr-stack.md) | `purejsimage/scientific/writers/ome-zarr` | Calibrated stacks for microscopy | 50.4&nbsp;KiB | 18.1&nbsp;KiB |
| [Geographic rasters](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scientific-datasets.md#geographic-rasters) | `purejsimage/geo` | Map coordinates, windows and grids | 157.3&nbsp;KiB | 45.8&nbsp;KiB |
| [All geographic readers](https://purejsimage.com/geo/) | `purejsimage/geo/readers/all` | GeoTIFF, GeoZarr, NetCDF and the rest | 1000.0&nbsp;KiB | 322.6&nbsp;KiB |
| [Analysis](https://github.com/PureJsImage/PureJsImage/blob/main/docs/built-in-analysis-operations.md) | `purejsimage/analysis` | Statistics, profiles, regions and projections | 313.2&nbsp;KiB | 88.7&nbsp;KiB |
| [Verified measurements](https://purejsimage.com/scientific/measurements/) | `purejsimage/analysis/measurements` | Measure a region and check the saved result later | 484.6&nbsp;KiB | 152.1&nbsp;KiB |

Core, Convert and Blocks count all files that load before the first call. Code for a format or a step loads on use. The whole package is 24.7 MiB unpacked and installs no other package. The 12 optional WASM files are 1.0 MiB together and load only when you import them.
<!-- package-metrics:components:end -->

[All package sizes](https://purejsimage.com/performance/#package-footprint) · [Sizes as JSON](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/generated/package-metrics.json) · [API reference](https://purejsimage.com/docs/api/)

## Where it runs

| Topic | Support |
| --- | --- |
| Node.js | 22 and newer. Tested on 22, 24 and 26. We recommend 26. |
| Browsers | Current Chromium, Firefox and WebKit, with the same imports. `purejsimage/browser` is the explicit browser entry. [Workers and one-file pages](https://github.com/PureJsImage/PureJsImage/blob/main/docs/browser-support.md) |
| AWS Lambda | No layer or native build. [Run a handler locally](https://purejsimage.com/recipes/lambda.md) · [ZIP example](https://purejsimage.com/blog/sharp-aws-lambda/) |
| Dependencies | The first-party TypeScript codecs have no runtime dependency tree, native addon or system executable. |
| Memory | Many operations process rows, strips, tiles or regions to avoid source-sized RGBA buffers. Some need the full image. [How a JPEG resize reuses memory](https://purejsimage.com/#memory-model) |
| WASM | Optional accelerators. You import and register them yourself. The default TypeScript path never loads them. [Setup](https://purejsimage.com/api/#wasm-acceleration) |
| Stability | Public APIs are before 1.0 and can still change. [Changelog](https://github.com/PureJsImage/PureJsImage/blob/main/CHANGELOG.md) · [Roadmap](https://github.com/PureJsImage/PureJsImage/blob/main/ROADMAP.md) |

## Guides and examples

| Topic | Links |
| --- | --- |
| Uploads | [Fit a JPEG under a byte limit](https://purejsimage.com/recipes/upload.md) · [React preview](https://purejsimage.com/guides/react-image-upload/) · [Starter project](https://github.com/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload) |
| Servers | [Thumbnail](https://purejsimage.com/recipes/thumbnail.md) · [Express, Next.js and Workers](https://purejsimage.com/guides/image-endpoints/) · [Deno and Supabase](https://purejsimage.com/guides/deno-supabase/) · [PDF page in a Worker](https://purejsimage.com/guides/cloudflare-pdf-page/) · [V8 isolates for agents](https://purejsimage.com/guides/isolates/) · [Install without a network](https://purejsimage.com/guides/offline-install/) |
| Photos | [Avatar crop](https://purejsimage.com/resize-image-nodejs/#crop) · [EXIF orientation](https://purejsimage.com/exif-orientation-test/) · [Photo credits](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#write-jpeg-credits-and-density) · [Near-duplicates](https://purejsimage.com/guides/find-duplicate-images/) · [Transparent PNG to JPEG](https://purejsimage.com/blog/transparent-png-to-jpeg/) |
| Editing | [Canvas and border](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#create-a-canvas-and-add-a-border) · [Overlays](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#draw-a-badge-and-place-several-overlays) · [Text watermark](https://purejsimage.com/guides/text-watermark/) · [Color](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#adjust-color-and-opacity) · [Warp](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#warp-an-image) · [Clean up a scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#clean-up-a-scan-or-mask) |
| Animation | [PNG, GIF and WebP](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#animated-png-gif-and-webp) · [Edit frames](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#edit-a-range-of-animation-frames) · [Animated logo](https://purejsimage.com/blog/animated-logo/) |
| HDR and precision | [HDR JPEG resize](https://purejsimage.com/blog/hdr-jpeg-resize/) · [Sample precision](https://github.com/PureJsImage/PureJsImage/blob/main/docs/native-precision.md) |
| Microscopy | [Leica stack to OME-Zarr](https://purejsimage.com/scientific/ome-zarr-writing/?sample=leica#conversion-lab) · [Electron microscopy lab](https://lab.purejsimage.com/) · [4D-STEM](https://purejsimage.com/4d-stem/) |
| Astronomy | [Pillars of Creation](https://purejsimage.com/astronomy/#nebula) · [Align three Hubble exposures](https://purejsimage.com/astronomy/hubble/) · [Spectrum from a FITS cube](https://github.com/PureJsImage/PureJsImage/blob/main/docs/astronomy.md#try-a-fits-cube) · [TESS light curve](https://purejsimage.com/blog/tess-light-curve/) |
| Maps | [Geographic readers](https://github.com/PureJsImage/PureJsImage/blob/main/docs/geo-architecture.md) · [TIFF and COG](https://purejsimage.com/tiff/) · [NetCDF](https://github.com/PureJsImage/PureJsImage/blob/main/docs/netcdf-cf.md) · [GeoZarr](https://github.com/PureJsImage/PureJsImage/blob/main/docs/geozarr-reader.md) |
| No build step | [Compress a JPEG](https://purejsimage.com/recipes/html-jpeg.md) · [Measure heights](https://purejsimage.com/recipes/html-gsf.md) · [Read a FITS cube](https://purejsimage.com/recipes/html-fits.md) |
| Coding agents | [llms.txt](https://purejsimage.com/llms.txt) · [Docs as JSON](https://purejsimage.com/docs/index.json) · [Formats as JSON](https://purejsimage.com/capabilities.json) |
| Everything | [All guides](https://purejsimage.com/guides/) · [Guide index](https://github.com/PureJsImage/PureJsImage/blob/main/docs/README.md) · [Example projects](https://github.com/PureJsImage/PureJsImage/tree/main/examples) · [Blog](https://purejsimage.com/blog/) · [YouTube](https://www.youtube.com/playlist?list=PLBcQMC3bJffc) |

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
| [Pi · Look at TIFF and PDF](https://purejsimage.com/integrations/pi/) | `pi install npm:@purejsimage/pi` |
| [AI SDK · Look at TIFF and PDF](https://purejsimage.com/integrations/ai-sdk/) | `npm install ai @purejsimage/ai-sdk` |
| [just-bash · Open TIFF and PDF](https://purejsimage.com/integrations/just-bash/) | `npm install just-bash @purejsimage/just-bash` |
| [PDF · Pages to PNG or JPEG](https://purejsimage.com/integrations/pdf/) | `npm install @purejsimage/pdf` |
| [TIFF · Pages to PNG, and values](https://purejsimage.com/integrations/tiff/) | `npm install @purejsimage/tiff` |
| [PSD · Picture and layers to PNG](https://purejsimage.com/integrations/psd/) | `npm install @purejsimage/psd` |
| [DICOM · Frames to PNG](https://purejsimage.com/integrations/dicom/) | `npm install @purejsimage/dicom` |

## Compared with other libraries

| Library | Keep it when | Move or combine |
| --- | --- | --- |
| Sharp | Native binaries work in your deployment and speed matters most | [From Sharp](https://purejsimage.com/guides/migrate-from-sharp/) · [Sharp on Vercel](https://purejsimage.com/guides/sharp-vercel/) |
| Jimp | You need its plugins and your photos fit in memory | [From Jimp](https://purejsimage.com/guides/migrate-from-jimp/) · [Add WebP to Jimp](https://purejsimage.com/guides/jimp-webp/) |
| ImageScript | It already covers your formats | [From ImageScript](https://github.com/PureJsImage/PureJsImage/blob/main/docs/migrate-from-imagescript.md) · [Watermark example](https://github.com/PureJsImage/PureJsImage/blob/main/examples/migrations/imagescript.ts) |
| image-js | You use its image analysis functions | [PureJsImage and image-js](https://purejsimage.com/guides/image-js/) |

[Libraries for serverless functions](https://purejsimage.com/guides/serverless-image-libraries/) · [Upgrade from an older PureJsImage](https://purejsimage.com/guides/upgrade-from-0-17/)

## Research references

Papers that led to changes in the codecs and readers. [What we took from each one](https://github.com/PureJsImage/PureJsImage/blob/main/docs/research-references.md)

| Area | Papers | Our measurements |
| --- | --- | --- |
| Lossless WebP | Wu, [*Improved LZ77 Compression with Match-Length-Dependent Sliding Windows*](https://arxiv.org/abs/2610.06530v1) | [WebP report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/webp/lossless.md) · [PR 78](https://github.com/PureJsImage/PureJsImage/pull/78) |
| LZ4 and Zstandard | Shavidze, [GPU LZ77](https://arxiv.org/abs/2608.10188) and [random access](https://arxiv.org/abs/2609.16731) | [Decompression report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/decompression/README.md) · [PR 79](https://github.com/PureJsImage/PureJsImage/pull/79) |
| Huffman decoding | Zavadskyi and Kovalchuk, [*Engineering a Faster Huffman Decoder*](https://doi.org/10.1109/DCC66757.2026.00029) | [Decompression report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/decompression/README.md) |
| Blosc and Bitshuffle | Yang et al., [scientific compression with GPUs](https://doi.org/10.1145/3806645.3807811) · [Bitshuffle](https://github.com/kiyo-masui/bitshuffle) | [Decompression report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/decompression/README.md) |
| PNG palettes | Isaacs et al., [FastPair](https://arxiv.org/abs/2609.15034) · Lemire, [Base64 decoding](https://arxiv.org/abs/2610.17406) · [Arm palette example](https://developer.arm.com/documentation/101964/latest/) | [PNG and JPEG report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/jpeg-png-decode/README.md) · [PR 80](https://github.com/PureJsImage/PureJsImage/pull/80) |
| PNG filters | W3C, [PNG specification, filters](https://www.w3.org/TR/png-3/#9Filters) | [PNG and JPEG report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/jpeg-png-decode/README.md) |
| JPEG color | Park and Nagarakatte, [RLIBM](https://arxiv.org/abs/2510.13426) | [Test of all 16,777,216 colors](https://github.com/PureJsImage/PureJsImage/blob/main/tests/jpeg-ycbcr.test.ts) |
| ICC color | Zhang et al., [Certunda](https://arxiv.org/abs/2612.12468) (our check was developed independently) | [PNG and JPEG report](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/jpeg-png-decode/README.md) |

## Citation

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22087667.svg)](https://doi.org/10.5281/zenodo.22087667)

| Cite | Identifier |
| --- | --- |
| The project | [10.5281/zenodo.22087667](https://doi.org/10.5281/zenodo.22087667) · [CITATION.cff](https://github.com/PureJsImage/PureJsImage/blob/main/CITATION.cff) |
| Version 0.21.0 | [10.5281/zenodo.25130571](https://doi.org/10.5281/zenodo.25130571) |
| Version 0.16.0 | [10.5281/zenodo.22071815](https://doi.org/10.5281/zenodo.22071815) |
| Research registries | [RRID:SCR_028874](https://scicrunch.org/resolver/SCR_028874) · [bio.tools](https://bio.tools/purejsimage) |

<a id="space-and-satellite-images"></a>

## Image credits

| Picture | Source | License |
| --- | --- | --- |
| Whirlpool Galaxy and other Hubble images | NASA, ESA, S. Beckwith and the Hubble Heritage Team (STScI/AURA); Jeff Hester, Paul Scowen (ASU) and NASA/ESA. Cropped and color mapped. [Sources and changes](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/astronomy/samples/SOURCES.md) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Dendrites | [Project007.lif](https://doi.org/10.5281/zenodo.6606445), © Peter Zentis, University of Cologne (2022). One plane, with more contrast. [Changes](https://purejsimage.com/demo-data/scientific/leica/) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| San Francisco Bay | Sentinel-2 scene `S2B_10SEG_20240627_0_L2A`. [Render script](https://github.com/PureJsImage/PureJsImage/blob/main/scripts/render-sentinel2-showcase.ts) | Contains modified Copernicus Sentinel data 2024 |

## Development

First pull requests are welcome. If PureJsImage helped you, please
[star the repo](https://github.com/PureJsImage/PureJsImage) and share what you built.

| Topic | Links |
| --- | --- |
| Start | [Your first change](https://github.com/PureJsImage/PureJsImage/blob/main/CONTRIBUTING.md#your-first-change) · [Open issues](https://github.com/PureJsImage/PureJsImage/issues) · [Contributing guide](https://github.com/PureJsImage/PureJsImage/blob/main/CONTRIBUTING.md) |
| Plans | [Roadmap](https://github.com/PureJsImage/PureJsImage/blob/main/ROADMAP.md) · [Architecture](https://github.com/PureJsImage/PureJsImage/blob/main/docs/architecture/project-spec.md) · [Capability manifest](https://github.com/PureJsImage/PureJsImage/blob/main/capabilities/manifest.json) |
| Story | [Why I started building PureJsImage](https://ard.ninja/blog/2026-08-20-why-i-started-building-purejsimage/) · [Video, 13 min](https://www.youtube.com/watch?v=zQfWFeMSOOI) |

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
