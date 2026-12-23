# Convert: one command for photos and scientific files

Status: approved as drafted, 21 December 2026. Nothing here is implemented. The measurements come
from a throwaway prototype on `f0e0b883`, one local run each. [Blocks](blocks.md) describes the larger
system this recipe belongs to.

The approved [next cycle](image-programs.md) builds on this page and lists the points it changes.

## Goal

`inspect` tells an agent what a file is. `convert` turns that file into something it can use. The
two together should do for images in JavaScript what ffprobe and ffmpeg do for video, with the
browser as the main target.

One recipe covers a phone photo, a microscope stack and a 6.9 GB slide. The same recipe runs in the
browser, in Node.js and from the command line.

```js
import { convert } from 'purejsimage/convert'

const { bytes, mimeType, changes } = await convert(file, {
  format: 'webp',
  width: 1024,
  maxBytes: 100_000,
})
```

```sh
purejsimage convert photo.jpg photo.webp --width 1024 --max-bytes 100000
purejsimage convert stack.lif plane.png --dataset 0 --at z=3 --channel 1
purejsimage convert heights.gsf crop.npy --region 100,80,64,32
```

## The recipe

A recipe is a flat JSON object. Every field has a command-line flag with the same name, so an agent
that knows one knows the other. Only `format` is required. The command line takes it from the output
file name.

| Group | Field | Meaning | Default |
| --- | --- | --- | --- |
| Select | `reader`, `dataset`, `axes`, `at`, `channel`, `frame`, `level` | Same names and meaning as `inspect` and `preview` | Refuse when the file needs a choice |
| Select | `region` | `{ x, y, width, height }` in full-resolution pixels of the picture as displayed. With `level`, in that level | Whole image |
| Select | `as` | `photo`, `data` or `auto` | `auto`, see [routing](#photo-or-data) |
| Show data | `range` | `[min, max]` mapped to black and white | 1st to 99th percentile |
| Show data | `palette` | `grayscale`, `viridis`, `magma`, `plasma`, `inferno` | `grayscale` |
| Size | `width`, `height` | Maximum output size. Never enlarges | Source size |
| Size | `fit` | `inside`, `cover`, `contain`, `fill`. Applies when both dimensions are set | `inside` |
| Size | `background` | Fill for `contain` and for removed transparency | `#ffffff` |
| Write | `format` | `jpeg`, `png`, `webp`, `avif`, `gif`, `npy` | Required |
| Write | `quality`, `lossless` | Passed to the encoder | Encoder default |
| Write | `maxBytes` | Complete file size limit. JPEG and WebP only | None |

The order is fixed: select, orient, crop, show data, resize, encode. A caller who needs blur, text
or another order uses the existing `open().resize().webp()` pipeline.

Unknown fields fail and the error lists the valid ones. There are no aliases. `npy` keeps original
values, so it rejects `width`, `height`, `range` and `palette`.

Values that cannot be JSON go in a third argument: `signal`, `name`, `companions`, `limits` and
`codecs`.

## Photo or data

The library has two engines. The image pipeline handles pictures. The scientific readers handle
measured values. TIFF and JPEG 2000 can hold either, and `inspect` sends both to the scientific
readers today. A color TIFF with a palette then has its palette index numbers drawn as if they were
measurements, in false color.

`auto` uses these rules in order:

1. `npy` output is always data.
2. A recipe with `range` or `palette` is data.
3. A format that only holds pictures is a photo. A format that only holds measurements is data.
4. A TIFF or JP2 is a photo when it is RGB, indexed color, or gray with 8 bits or fewer, and has no
   map position, calibration, or extra axes. Otherwise it is data.
5. A whole-slide image uses its scientific reader, which reads the stored pyramid.

On 214 local TIFF, JP2 and PNG files, rule 4 moved 17 from data to photo. It would also open three
1-bit and 2-bit TIFFs that `inspect` rejects today. Eight of the 17 are Sentinel-2 class or
probability maps stored as plain 8-bit gray. Their values are kept, so they look dark. Adding
`range` spreads them out. The result always says which route it used.

## What comes back

```js
{
  schemaVersion: 1,
  bytes, mimeType, format, width, height,
  as: 'data',
  source: { reader, width, height, selection },
  changes: [
    { code: 'VALUES_TO_COLORS', message: '7204 to 38149 (no unit) shown in grayscale' },
    { code: 'LEVEL_USED', message: 'Read pyramid level 3, 958 x 974' },
  ],
  recipe: { version: 1, format: 'webp', width: 800, range: [7204, 38149], ... },
}
```

`recipe` is the input with every default filled in, including the measured range. Saving it and
running it again gives the same picture.

`changes` lists what the output no longer carries:

| Code | When |
| --- | --- |
| `VALUES_TO_COLORS` | Measurements became display colors. Gives the range, unit and share of clipped values |
| `ANIMATION_DROPPED` | The output format holds one frame |
| `ALPHA_FLATTENED` | Transparency was filled with `background` |
| `PRECISION_REDUCED` | More than 8 bits became 8 |
| `METADATA_DROPPED` | EXIF, GPS, XMP, calibration or map position was left out |
| `LEVEL_USED` | The pixels came from a stored smaller copy |
| `NEAREST_SAMPLED` | Pixels were skipped instead of averaged |
| `QUALITY_CHOSEN` | `maxBytes` selected the quality |

`explainConvert(input, recipe)` and `--dry-run` return the same object without `bytes`. They read
metadata only, so they cannot know an automatic range, a chosen quality or the final size. The name
follows `explainImage` and `explainVariants`. The CLI already uses `plan` for measurement jobs.

## When the file needs a choice

`convert` never guesses between datasets or channels. It fails with the code `inspect` uses, lists
the choices and gives a recipe that would work:

```json
{
  "code": "CHOOSE_DATASET",
  "message": "This file has 4 datasets. Set dataset to 0, 1, 2 or 3.",
  "choices": [{ "dataset": 0, "axes": { "x": 512, "y": 512, "z": 7, "channel": 4 } }],
  "next": { "format": "webp", "dataset": 0, "at": { "z": 0 }, "channel": 0 }
}
```

Today the message is `Choose a zero-based dataset index with --dataset.` in the JavaScript API as
well. An agent writing browser code has no `--dataset`.

## How it fits the existing code

- The recipe is separate from `PipelineOperation` and from analysis graphs, as the
  [platform plan](application-platform.md) requires. It is translated into existing pipeline and
  reader calls.
- `purejsimage/convert` and `purejsimage/convert/node` are new entries. The root package never
  imports them. They load readers and encoders on demand, as `purejsimage/inspect` does.
- HEIC never activates on its own. The error names the experimental import, and a caller can pass
  that codec in `codecs`. The same applies to WASM accelerators.
- JPEG downscales keep using the bounded-row decoder. Data goes to the pipeline as raw pixels. The
  prototype went through a temporary PNG, which the real version must not do.
- `preview` stays for quick looks and contact sheets, on the same routing and selection code.
- `src/convert.ts` already holds pixel-format conversion, so the new code needs another folder name.

## Settle before 0.29

`inspect` and `preview` are unreleased. Convert reuses their field names, so 0.29 fixes these names
for good. Five behaviors should change first. All five reproduce on `f0e0b883`.

| Problem | Example | Change |
| --- | --- | --- |
| Color TIFF shown in false color | `libtiff-palette-1c-8b.tiff` | Use the routing rules above |
| 1-bit TIFF scans do not open | `libtiff-miniswhite-1c-1b.tiff` returns `UNSUPPORTED_PROFILE`. The TIFF codec reads it | Fall back to the image codec |
| A crop chosen from a rotated photo fails | `orientation-5.jpg` shows 384 x 256. A crop at x 288 is "outside the stored image" | Use displayed coordinates |
| Large overview decodes the same tiles for every row | Leica SCN level 2: 26 s and 325 MB read. In two halves: 2 s and 1.9 MB | Keep decoded tiles between rows |
| A large region ignores the pyramid | 16,384 px of an NDPI at 512 px reads level 0 in 2.6 s | Pick the level from the output size |

The CLI should also accept an `https:` URL. `HttpRangeSource` already works underneath: a 1,024 px
WebP from a 327 MB slide on a local server took 15 requests and 3.6 MB. The server must support
range requests.

## Prototype results

About 40 lines over the existing entries. Files are from the companion corpus and the site demos.

| Task | Route | Result | Time |
| --- | --- | --- | ---: |
| 24 MP photo to WebP under 100 KB | photo | 1,024 x 683, 99,812 bytes, quality 74 | 1,150 ms |
| Portrait to 400 x 400 JPEG, `cover` | photo | 26,270 bytes | 211 ms |
| Transparent WebP to JPEG | photo | Flattened onto white | 61 ms |
| Animated GIF to WebP | photo | 70 frames kept | 103 ms |
| Animated GIF to JPEG | photo | Frame 0, `ANIMATION_DROPPED` | 5 ms |
| Palette TIFF to PNG | photo | Correct colors | 107 ms |
| 1-bit scan to PNG | photo | 157 x 151, black and white | 15 ms |
| Landsat band to WebP | data | 787 x 800 from level 3 | 393 ms |
| GSF heights to PNG | data | Range in metres | 52 ms |
| GSF region to NPY | data | 64 x 32 float32 values | 4 ms |
| LIF with nothing chosen | none | `CHOOSE_DATASET` | 40 ms |
| LIF plane to WebP | data | 512 x 512 | 92 ms |
| 6.9 GB NDPI to JPEG | data | 1,024 x 552 from level 5 | 1,124 ms |

## Build order

1. **0.29.** The five changes above and URL input. Release `inspect`.
2. **Agent tasks.** Write ten tasks, mostly in the browser, before the implementation. Run them
   with no mention of PureJsImage, then with it installed. Record the pass rate, steps and tokens.
3. **Convert, first version.** The recipe on this page, `explainConvert` and the CLI command.
4. **Second version.** OME-Zarr stacks through the existing `preflightOmeZarrStack`, then TIFF and
   JPEG XL output, then several outputs from one decode through `variants`.

The first version is done when:

- the 13 tasks above pass in Node.js, Chromium, Firefox and WebKit with the same decoded pixels;
- photo output matches the equivalent hand-written pipeline byte for byte;
- NPY output matches `extract` byte for byte;
- a returned `recipe` reproduces its own output;
- the first browser download stays close to the inspector's, 68 KB gzipped in this checkout;
- the agent tasks have been run and the results recorded, good or bad.

After release, fields can be added. A field never changes its name, meaning or default within
`version: 1`.

## Not in the first version

Folders, several outputs per call, drawing, filters, camera RAW, SVG input, keeping EXIF or GPS, and
writing to a stream. The existing APIs cover most of these.

## Approved decisions

1. **Flat recipe with a fixed order.** A list of steps is more flexible, but every caller then has
   to get the order right.
2. **Grayscale by default for data.** In `preview` too, which uses viridis today. False color looks
   like a mistake when the reader expected a photo.
3. **OME-Zarr in the second version.** It writes a folder of files and needs its own output type.
   The cost is that the first version converts scientific files only to pictures and NPY.
