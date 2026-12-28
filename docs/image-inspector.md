# Inspect an image or a scientific dataset

## Quick Answer

Run `purejsimage inspect FILE` to find a reader, check dimensions and see
the available operations. Run `purejsimage preview FILE --output view.png`
for a picture. Use `extract` for original numbers and `scan` for a
directory. Try the [image inspector](/tools/image-inspector/) to make a
selection and copy the corresponding JavaScript or CLI commands.

These commands and the `purejsimage/inspect` entry point need version
0.29.0 or newer. The [measurement CLI](/cli/) has `plan`, `run` and
`verify` for a record of the inputs and the measurement.

## Install

Use Node.js 22 or newer.

```sh
npm install purejsimage
npx purejsimage inspect FILE
```

To repeat the examples below, get a folder with real files and small test
controls. Start in a checkout of PureJsImage with Node.js 26 and a POSIX
shell.

```sh
npm ci
work=$(mktemp -d)
npm run demo:inspect -- "$work/experiment"
cp tests/fixtures/scientific-containers/raman.wdf "$work/"
cd "$work"
npm install purejsimage
export PATH="$PWD/node_modules/.bin:$PATH"
purejsimage --help
```

Use this directory for the examples. Keep the original files
unchanged. Choose new output names on a second run.

## Choose an inspection function

Import from `purejsimage/inspect` in Node.js and in browsers. In a browser, a `File`
supplies both the name and the bytes. Nothing is uploaded. In Node.js the same
import also accepts a path and can find sibling files.

| Call | What you get |
| --- | --- |
| `inspect(file)` | Automatic identification, dimensions, datasets and available operations. Check `status` before reading pixels. |
| `preview(file, options)` | PNG or JPEG bytes and the selection, orientation or color mapping used for display. |
| `readPoint(file, { x, y })` | One native scalar value, its validity, coordinates and unit when known. For stored counts, `conversion` gives the scale, offset and unit, and `described` is the value after them. |
| `extract(file, { region })` | Original samples in a NumPy array and a JSON sidecar. |
| `scan(files)` | An inventory of related files, missing companions and differences between groups. Use `scanDirectory(path)` for a Node folder. |
| `openInspection(file)` | A session that reuses metadata. It has `preview`, `readPoint` and `extract`. Await each read and call `close()` when finished. |

The [interactive inspector](/tools/image-inspector/) shows the selected dataset
and copies the same options into JavaScript or a CLI command.

## Open a file by address

Pass a `URL` object in JavaScript, or put the address in the command. The server
must support byte ranges, and a browser also needs CORS access.

```js
import { inspect, preview } from 'purejsimage/inspect'

const slide = new URL('https://example.com/slide.ndpi')
const { datasets } = await inspect(slide)
const picture = await preview(slide, { dataset: 0, width: 1024 })
```

```sh
purejsimage inspect https://example.com/slide.ndpi
```

Only the parts needed for each call are read. A plain string is treated as a file
path, so use `new URL(...)` in code. Companion files are not fetched from the
address. If the file changes on the server during a session, later reads fail
and you need to open it again.

## Open a file without an extension

```sh
purejsimage inspect experiment/renamed/no-suffix
purejsimage preview experiment/old-faithful.jpg --width 480 --output thumb.jpg
```

The first command opens a 340,598-byte JPEG. Here are selected fields
from the JSON result.

```json
{
  "schemaVersion": 1,
  "status": "open",
  "code": "METADATA_OPEN",
  "verified": "metadata",
  "image": { "width": 1680, "height": 1120, "hasAlpha": false },
  "next": ["preview", "INPUT", "--output", "preview.png"]
}
```

The thumbnail is 480 × 320. For photos the preview applies the stored
orientation after any crop. PNG preserves alpha. JPEG uses a white
background. Width and height set a bounding box, 512 × 512 by default.
The preview does not enlarge a small source.
The [720-pixel preview and copied Node code](/assets/inspector/photo.jpg)
show an earlier result. Running that code now gives a 720 × 480 JPEG
of 73,392 bytes, 78.5% smaller than the original.

`next` holds arguments. Replace `INPUT` with the actual path and pass
the array to a process without a shell. Prefix a relative path starting
with a dash with `./`. Check the exit code and parse stdout as JSON.

## Read a height and change the display

```sh
purejsimage inspect --input experiment/hela-z.gsf
purejsimage inspect --reader gsf --input experiment/hela-z.gsf
purejsimage preview experiment/hela-z.gsf --palette magma --output surface.png
purejsimage extract experiment/hela-z.gsf --point 144,81
purejsimage extract experiment/hela-z.gsf --region 143,81,3,2 --output heights.npy
```

This 300 × 300 field has float32 heights in metres. The two points
(144,81) and (81,144) differ by **+7.81 nm**.
[See both points on the surface](/assets/inspector/surface.jpg). Coordinates start at zero.
The rectangle is X, Y, width, height in samples. Keep `heights.npy.json`
beside `heights.npy` for the shape, axis order, origin, steps, units and
missing-value information. The sidecar may include labels from the source.

The display normally uses the first and 99th percentiles of a bounded
sample. With version 0.31.0 or newer, a gray DICOM frame uses the first window
of the file, `notes` names it, and `--range auto` measures the values instead.
Check `display` for the actual range, method and units. A constant
field gets a wider range. Missing cells display as black. An entirely
invalid selection has no useful preview. A point with `valid: false`
must be excluded from calculations. A dataset can state several missing
values: `noData`, more of them in `otherNoData`, and `validRange` with the
smallest and largest valid sample. All are stored numbers, before the
`conversion`. Nonfinite values and 64-bit integers
use strings in JSON. Color changes never change the native samples.

## Repair a missing pair

```sh
purejsimage inspect experiment/missing/square.hdr
```

This command deliberately exits 2. Here are selected fields.

```json
{
  "status": "missing-companion",
  "code": "MISSING_COMPANION",
  "verified": "header",
  "datasets": [{ "width": 64, "height": 64, "channels": 120, "operations": [] }]
}
```

The matching apple data is in the complete pair under `experiment/apple`.
Choose one same-folder payload with the header stem and no extension or
one of `.bin`, `.raw`, `.img`, `.dat`, `.bsq`, `.bil` and `.bip`. Conflicting candidates need a
choice. A matching size alone cannot authenticate the acquisition.

```sh
purejsimage inspect experiment/apple/square.hdr
purejsimage preview experiment/apple/square.hdr --channel 78 --output apple.png
purejsimage extract experiment/apple/square.hdr --channel 78 --point 8,12
```

The value is 3.9739084243774414. The header lists 793.3 at band 78
without a wavelength unit. Keep that unit unknown.
[See the recovered pair on a phone](/assets/inspector/mobile.jpg) with band 35 selected.

## Choose a plane

Read `datasets` in order. `--dataset N` chooses a dataset by index
and starts an inspection page there. Follow `nextDataset` for more than
eight datasets. Slide files and DM3 or DM4 files store smaller pictures
beside the main one. Their datasets have a `role`: `main`, `label`,
`overview` or `thumbnail`. The only `main` dataset is the default, and the
message names it. Choose channels or spectral bands explicitly.
A TIFF with an Orientation tag is read as the turned picture, with `orientation`
in the dataset. Add `--reader tiff` to read its samples as stored. A single
dataset with clear X and Y can default to frame, time or Z index zero.
Check `selection.defaults`, `selection.fixed` and `selection.region`.

```sh
purejsimage inspect raman.wdf
purejsimage inspect --reader wdf --input raman.wdf
purejsimage extract raman.wdf --at shift=2 --point 1,1
purejsimage preview experiment/dendrites.lif --channel 1 --at z=2 --output plane.png
purejsimage preview experiment/dendrites.lif --channel 1 --contact-sheet --axis z --count 4 --output planes.png
```

The second command uses the published measurement response. The tiny
Raman test map gives 25 at shift 575. The Leica sheet shows Z indices
0, 2, 4 and 6. Use `sheet.cells` to relate a cell to its source. Each
panel uses its own display range unless you give a shared `--range LOW,HIGH`.
A stack sheet can show up to 16 planes.

Use `--axes x,y` to order two display axes where the reader allows it.
Repeat `--at AXIS=INDEX` for other axes. A full preview can select a
lower-resolution level first. A region or a point uses level 0 unless
you specify `--level N`. Coordinates then refer to that level.

For NEXRAD reflectivity, request `--axes range,azimuth`. The columns are
range gates and the rows are rays in acquisition order. The preview shows
raw codes on this grid. It has no map projection. To read a gate use
`purejsimage extract VOLUME --axes range,azimuth --point 46,118`.

## Collections

```sh
purejsimage scan experiment --output inventory.json
purejsimage scan experiment --output inventory.json --contact-sheet overview.png --resume
purejsimage scan experiment --output inventory.json --contact-sheet overview.png --thumbnails --like controls/a.gsf --point 2,1 --resume
```

The first scan finds 23 files in 15 groups. Twelve open. The header alone,
a truncated surface and a text note need attention. The second command
adds a sheet. Look up each cell in the inventory. The first 16 groups
fit on the sheet. A red cross marks a missing preview. Thumbnails use
middle indices and individual display ranges. For an even number of
indices the lower of the middle two is used.

The third command reads a fresh point on matching calibrated scalar
grids. It finds 5 V and 15 V. A third control has different spacing.
Equal dimensions alone cannot establish alignment.

Keep outputs outside the input directory. For `--resume`, keep the
hidden `.inventory.json.scan` folder next to the report. Membership,
hashes, processing options and the installed implementation determine
reuse. Missing thumbnails can be rebuilt. Use a fresh output if you
edited or moved a result. The regular scan hashes files up to 32 MiB
each and 256 MiB total. Unverified inputs are read again. `--strict`
requires hashes within the identity budget, 512 MiB by default.

The scanner skips links and hidden names except Zarr metadata. It stops
at 8,192 files, 16,384 directory entries or 16 levels. A report can be
up to 16 MiB. It includes relative names, hashes and selected values.
Keep it private if these could identify people or experiments.

To compare the [built-in browser collection](/assets/inspector/collection.jpg) with the CLI, start from the
same demo directory. Download the inventory in the inspector and compare
`entries` and `summary`.

```sh
mkdir collection
cp experiment/old-faithful.jpg experiment/hela-z.gsf experiment/dendrites.lif collection/
cp -R experiment/apple experiment/missing collection/
purejsimage scan collection --output five-groups.json
```

To review a real folder, use the inspector's folder picker. If it is
unavailable, select related files together. A flat multi-selection loses
the folder names needed to distinguish duplicate filenames.
Some pickers omit hidden Zarr metadata. WebKit returned 20 files on the
demo instead of 23. If the inspector warns about a missing store root,
use the CLI scan to include the metadata. The browser can only group
the files it receives.

## JavaScript cookbook

Save this as `surface.mjs` beside `experiment` and run `node surface.mjs`.
Keep a document open for repeated interactive reads of **unchanged** inputs.
Await each read before starting another. Close and reopen on replacement.

```js
import { openInspection } from 'purejsimage/inspect'

const surface = await openInspection('experiment/hela-z.gsf')
try {
  const a = await surface.readPoint({ x: 144, y: 81 })
  const b = await surface.readPoint({ x: 81, y: 144 })
  if (a.valid && b.valid && a.unit === 'm' && b.unit === 'm') {
    console.log((a.value - b.value) * 1e9, 'nm')
  }
} finally {
  await surface.close()
}
```

For one selection use the standalone functions. Save this as `band.mjs`
and run `node band.mjs` in the same directory.

```js
import { writeFile } from 'node:fs/promises'
import { inspect, preview, readPoint } from 'purejsimage/inspect'

const input = 'experiment/apple/square.hdr'
const info = await inspect(input)
if (info.status !== 'open') throw new Error(info.message ?? info.code)
const band = { channel: 35 }
const image = await preview(input, { ...band, palette: 'viridis' })
await writeFile('band.png', image.bytes, { flag: 'wx' })
const point = await readPoint(input, { ...band, x: 8, y: 12 })
console.log(point.value, point.valid, point.selection.fixed)
```

With a browser bundler, add `<input id="files" type="file" multiple>`.
Use this module and select `square.hdr` and `square.bin` together.
No path or upload is needed. A `Blob`, `Uint8Array`, `ArrayBuffer` or
random-access `ImageSource` also works. Supply `name` and `companions`
when bytes alone cannot identify related files.

```js
import { inspect, preview, selectInput } from 'purejsimage/inspect'

const picker = document.querySelector('#files')
picker.onchange = async () => {
  const files = [...picker.files]
  if (!files.length) return
  const { input, ...source } = selectInput(files, 'square.hdr')
  const info = await inspect(input, source)
  if (info.status !== 'open') return console.log(info.code, info.message)
  const view = await preview(input, { ...source, channel: 35 })
  const file = new File([view.bytes], 'band.png', { type: view.mimeType })
  console.log(file, view.selection.fixed)
}
```

Use `scan(files)` from the portable entry point to list groups first.
Each entry has a `primary` for `selectInput`. Use `scanDirectory(path)`
from the Node entry point for local folders. Pass an `AbortSignal` as
`signal` to cancel. A worker keeps processing off the browser's UI thread.

## What the result means

| Status | Next step |
| --- | --- |
| `open` | Check `datasets[].operations`. Metadata opened. A later pixel read can still fail. |
| `partial` | Read the available datasets and check the reason for omitted data. |
| `missing-companion` | Supply the exact sibling or directory members. Check `required` when present. |
| `ambiguous` | Follow `CHOOSE_READER`, `CHOOSE_DATASET` or `CHOOSE_PLANE`. Resolve conflicting companions first. |
| `recognized` | The signature has a name. Check the specific reader or opt-in requirement. |
| `unsupported` | Read the reason at the end of `message`. Use the format-specific documentation. Some profiles have no supported operation. |
| `malformed`, `unreadable` | Read the reason at the end of `message`. Check the file, its length and access. Keep other valid groups. |
| `limit-exceeded` | Read `message` for the limit. A crop cannot bypass a check on the entire source image. |

For `unsupported` and `malformed` files, `message` ends with the words of the reader. For example,
`Reason: ENVI header requires file type.` A reason can quote a few words from the file. It has at
most 240 characters and no control characters.

The CLI exits 0 on success, including a completed mixed scan. An
inspection that needs attention exits 2 and prints JSON to stdout.
A fatal error exits 1 with a diagnostic on stderr. Cancellation exits
130. In JavaScript, `inspect` returns a report. Operations that need a
choice can throw `InspectionError` with an `inspection` property.

## Limits and large files

The defaults are enough to preview a 4K screenshot or a 48 MP RGB photo. A ceiling does not reserve memory. Decoder buffers, input,
encoded output and runtime overhead also contribute to peak memory.

| Option | Inspection default | What it limits |
| --- | --- | --- |
| `maxInputBytes` | 256 MiB | Ordinary image input. A 48 MP raw RGB image needs 144 MB. JPEG XL uses the same default for the codestream. Scientific arrays are read by region and use read budgets, whatever the size of the file. A larger gray or RGB TIFF is read in the same way. |
| `maxPixels`, `maxDecodedBytes` | 268,435,456 pixels, 1 GiB | Ordinary source dimensions and decoded size. The streaming JPEG path keeps these limits. JPEG XL also checks its coefficient and filter storage against `maxDecodedBytes`. |
| `maxWorkingBytes` | 512 MiB, up to 1 GiB | Other ordinary previews, including the JPEG XL display canvas, must fit this limit at a minimum of four bytes per pixel. That allows up to 134,217,728 pixels at four bytes each. Higher depths or PNG scanline filters can lower that number. This also bounds scientific display and extraction buffers. |
| `maxPageSteps` | 600,000,000 | The work to draw one PDF page. [Raise it](https://github.com/PureJsImage/PureJsImage/blob/main/docs/draw-pdf-pages.md#large-maps) for a dense map that you trust. |
| `maxMetadataBytes`, `maxMetadataReads` | 64 MiB, 16,384 reads | Opening a file and its companions. PTU indexes every record even for one point. |
| `maxExecutionBytes`, `maxExecutionReads` | 512 MiB, 65,536 reads | One selection. Counts logical requests, including repeated reads outside the shared header. |
| `maxIdentityBytes` | 512 MiB | Full content checks with `scan(files, { strict: true })`. |
| `width`, `height` | 512 × 512, up to 4,096 per side | Output size. The source can be much larger. |

Set `limits` on the JavaScript call or pass a JSON file with `--limits`.
An 8,192 × 8,192 8-bit RGBA PNG uses 256 MiB for the pixels plus one filter
byte per row. It fits the default. Setting `{"maxWorkingBytes":268435456}`
limits previews to 256 MiB, so even a crop of this PNG exceeds the limit.
To restrict a service, use lower limits such as
`{"maxPixels":12000000,"maxInputBytes":16777216}`. Check
`datasets[].operations` and `message` even when metadata opens successfully.

Scientific previews prefer a suitable pyramid level. For large single-level
planes with region reads, `display.sampling: "nearest"` means the preview
uses a grid of pixel centers. A 512 × 512 view of a 3,601 × 3,601 SRTM
tile reads 512 rows. The selection keeps the original extent. Point reads
and NumPy exports still use the original samples. When a full view would
exceed the work limit, `next` can suggest a central region. NumPy exports
have a separate limit of 64 MiB and 1,048,576 rows.

The saved [measurement jobs](/cli/) retain a 16 MiB numerical working
budget. Stream adapters that retain compressed input in memory and the
separate worker service keep their 32 MiB input defaults.

ENVI inspection preserves the geographic transform for supported map
information. It reports index coordinates when map information is
missing or uses an unsupported rotation. Use `--reader geo/envi` to
require a geographic interpretation.

## Tested selections

These are examples checked on this branch. The discovery code considers
ordinary signatures, 138 registered scientific readers and 36 geographic
readers. A hint can shortlist a reader. Only a successful open confirms
the profile. Consult the [format catalog](/scientific-formats/) for other
layouts. The inspector never activates the experimental HEIC decoder.

For ordinary files, try JPEG, PNG (including APNG), GIF, WebP, BMP, ICO,
AVIF, JPEG XL, JPEG 2000 (JP2), TIFF, Radiance HDR, Netpbm (including PFM),
QOI or TGA. Support depends on the [codec profile](/codecs/).
TIFF and JP2 can also expose numerical planes. A multi-size icon uses the
codec's chosen entry. Select an animation frame with `frame` or `--frame`.

Both raw JPEG XL codestreams and containers expose dimensions, orientation,
bit depth, alpha and channel count. For animations, see `image.animation`
and `datasets[0].frames`. Use the [JPEG XL codec](/jpeg-xl/) to choose
an HDR output or inspect extra channels when a display choice is required.

| Input | Discovery | Inspection | Preview | Native selection |
| --- | --- | --- | --- | --- |
| Old Faithful without suffix | JPEG bytes | 1,680 × 1,120 | Oriented JPEG or PNG | Display only |
| Transparent PNG, lossless WebP | Signatures | Dimensions and alpha | PNG or JPEG | Display only |
| JPEG XL | Raw or container signature | Depth, channels and timing | Still or selected frame | Display only |
| ImageJ TIFF | TIFF tags | Z, channel and time | Selected plane | Point and NPY |
| Two linked OME-TIFFs | OME XML and UUID | Both files, two Z planes | Z=1 | 104 at (1,1) |
| HeLa GSF | GSF header | Calibrated float32 | Height map | Metres and NPY |
| Compact Keysight MI | MI header and buffers | Index axes | First height map | Height in µm |
| Raman WDF | WDF blocks | Map and shift axis | One shift | Point and NPY |
| Eagle FITS | FITS cards | Image axes, unknown value unit | Scalar image | Float32 and NPY |
| Leica LIF | LIF structure | Z and channel | Stack sheet | 41 at (256,256), Z=2, channel 1 |
| FLIR Vue Pro R | JPEG with FLIR records | Thermal and preview, both 640 × 512 | Choose the dataset | 2,811 detector counts at (414,151) |
| Ti Velox EMD | HDF5 and Velox groups | 13 datasets | Dataset 4, frame 0 | 27,419 at (144,81) |
| Apple ENVI | Header and sibling | 120 bands | Selected band | Point and NPY |
| Apple header alone | Header | Dimensions only | Needs data | Needs data |
| GeoTIFF, PNG with world file | Tags or affine sidecar | Transform, CRS only if known | Selected RGB level | NPY, all components |
| OME-Zarr directory | Root and array metadata | 3 test planes | Selected Z | 14 at (1,1), Z=1 |
| Aperio SVS | Slide tags | Pyramid | Small region | NPY, all components |
| Text note or unrecognized XML | No confirmed reader | Reason code | None | None |

The [sample credits](/demo-data/scientific/) cover the HeLa surface,
apple extract, [Leica stack](/demo-data/scientific/leica/) and
[Eagle crop](/demo-data/scientific/eagle/). The
[Old Faithful photo](/demo-data/old-faithful.md) is a resized USGS image.
The small Raman map, paired TIFFs, world-file grid, OME-Zarr directory,
imzML pair and damaged files are test controls. The
[Ti acquisition](https://doi.org/10.5281/zenodo.18155452) stays external.

## Velox coordinates

Earlier builds could swap the spatial axes in Velox image arrays. For
saved work, reopen the original file, check the dataset ID and frame,
then repeat the selection. The HAADF image in
[issue 109](https://github.com/PureJsImage/PureJsImage/issues/109)
stores rows, columns and frames in that order. Its public width is 467
and height is 420. On frame 0 the point (81,144) gives 24,757. Keep the
image and detector coordinates separate unless you know their registration.
