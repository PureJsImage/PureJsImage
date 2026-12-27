# Image programs: the next development cycle

Status: approved on 21 December 2026 and being built on the branch `image-programs`. The
[progress list](#progress) says what is finished. [Find, compare and read](find-compare-read.md) is
the cycle after it.
Prototypes and measurements behind it are listed in [the evidence](image-programs-evidence.md).
It extends [convert](convert.md) and [blocks](blocks.md), and lists every approved point it would
change under [Changes to approved plans](#changes-to-approved-plans).

## Summary

One small JSON document, called a program, describes any job on any image: open this, do these
steps, give me these results. `convert`, Blocks, the command line, the playground and a deep zoom
viewer all create or run the same program. One engine runs it in the browser and in Node.js.

```js
import { inspect, convert, openImage } from 'purejsimage'

const facts = await inspect(file)

const upload = await convert(file, { format: 'webp', width: 1024, maxBytes: 100_000 })

const cells = openImage(file).threshold({ below: 'otsu' }).split().objects()
const [table, picture] = await Promise.all([cells.table(), cells.outline().file()])
```

The cycle has eight milestones. All of them are built on one branch and reviewed in one pull request.
The release that carries them is decided separately. Where this page names 0.29 to 0.33, read it as
the order of work.

| Milestone | Result for a user | Release |
| --- | --- | --- |
| [M0](#m0-right-answers-first) | 18 of the 25 defects found in this study are fixed, and an agent can find our features | 0.29 |
| [M1](#m1-one-engine) | Several results from one read, in much less time | 0.30 |
| [M2](#m2-convert) | `convert`, including images for AI models and value-preserving TIFF and COG | 0.30 |
| [M3](#m3-blocks-that-give-right-answers) | Blocks that separate touching objects, combine images and check their own answers | 0.31 |
| [M4](#m4-any-size-live) | Live deep zoom of any file and program | 0.31 |
| [M5](#m5-one-website-app) | One website app to inspect, convert, build and share programs | Website |
| [M6](#m6-values-stacks-and-figures) | OME-TIFF, OME-Zarr, stacks, figures and model input | 0.32 |
| [M7](#m7-proof-and-promises) | A published test with new agents, and a stable program format | 0.33 |

## Decisions

All six recommendations were approved on 21 December 2026. HEIC through the platform decoder is
deferred. The [other choices](#other-choices-on-this-page) go ahead as written.

| # | Decision | Recommendation | Why, and what the other choice costs |
| ---: | --- | --- | --- |
| 1 | Fix JPEG rounding, which changes the pixels of nearly every color JPEG we decode | Yes, in 0.29 | Nearly every color JPEG comes out about half a level too dark. 200, 100, 50 decodes as 199, 99, 49. Saved recipes promise repeatable output, so a later fix would break that promise |
| 2 | Hold 0.29 until the M0 fixes are in | Yes | `inspect` and `blocks` are unreleased. Two of their rules give wrong science today: blur length depends on the pyramid level, and blur spreads missing samples |
| 3 | Run blocks on a new small engine and leave the analysis graph to its current users | Yes, with a test after one week that can stop it | One prototype engine ran blocks, a photo resize, a two-date map comparison and a live view. The graph repeats work and has no ordered passes. The cost is a second engine to keep correct, because other parts of the library still use the graph. We did not try to extend the graph |
| 4 | Move the MCP package after docs, command line and playground | Yes. Build it when someone asks | One published test measured 1,421 input tokens for a command line task and 23,228 for MCP with two tools. This changes approved stage 3 |
| 5 | Open HEIC with the platform's own decoder, where the browser or phone has one, as an explicit opt-in | Not in this cycle | It would serve iPhone photos and ship no HEVC code of ours. It needs a legal opinion first, and that is your call |
| 6 | Budget: about 700 MB of corpus downloads now, and up to $150 for each full agent test round | Yes | Labelled nuclei, 16-bit scans, gain map photos and large rasters are missing, and the two costliest file bugs lived in that gap. The pilot cost $3.35 |

## What we learned

Ten agents built throwaway prototypes and tested them on real files. I repeated the results that
carry decisions. "Checked" means that I ran it again myself.

### 1. New agents did not find our best features

Eight tasks, one run each, `claude-sonnet-5-6`, no network. Checked against the raw transcripts.

| | Without PureJsImage | With PureJsImage, as packed today |
| --- | ---: | ---: |
| Correct, including one right refusal | 8 of 8 | 8 of 8 |
| Cost | $0.92 | $1.39 |
| Time | 5.9 min | 7.9 min |
| Used `inspect`, `blocks` or `look()` | | 0 of 8 |

One run each cannot prove a difference. It does show two things:

- **The features were invisible.** Agents read `package.json` (78 KB), searched `dist` and wrote
  their own PNG encoders. With a one-page guide in the package, two of five runs opened it, and
  those two switched to the short calls.
- **We do not help on small, simple files.** Without us, agents wrote working parsers for GSF, LIF
  and a slide format in a few calls. We have to win where a quick script fails: compressed or
  damaged files, very large images, many formats at once and answers that need checking.

### 2. Preparing images for AI models is growing fast

`@silvia-odwyer/photon-node`, a WASM image package, went from 15,501 downloads a week in December
2025 to 11.7 million a week in December 2026. Checked. It was the fastest growing of the established
image packages we looked at. The coding agents pi and OpenClaw depend on it, which probably explains
much of the growth. `sharp` stays far larger at 189 million a week.

The job is: make this image acceptable to a model, with no native binary. Our bounded,
dependency-free code fits it, and `convert` can do it with a few extra fields.

### 3. Right answers need more than new blocks

| Finding | Evidence |
| --- | --- |
| Blur length must not depend on the pyramid level | The same program on an NDPI crop finds 218 objects at full size. At 1/8 size it finds 100 with full-resolution lengths and 15 with today's rule. Checked |
| Two images must match by position | Two Landsat dates of one scene start 40 pixels apart. Subtracting equal pixel numbers ran without an error. Checked |
| Judge by overlap with labels, never by count | One chain found 213 of 209 nuclei, a perfect-looking count, while 49 of its objects match no nucleus. Checked |
| New blocks fix the result | F1 on those nuclei goes from 0.56 to 0.86, the same as SciPy and scikit-image. A larger size limit reached 0.92 in scikit-image. Checked |
| A smaller level is a preview | A tissue program finds 12,519 objects at full size and 3,281 at 1/16 |

### 4. Most waiting is repeated work

Blur, threshold and objects, then a table, an outline WebP and a `look()` picture. Checked on a
quiet machine:

| File | Today | Prototype, one shared pass |
| --- | ---: | ---: |
| 24 MP JPEG | 38.0 s | 7.3 s |
| NDPI region, 1,536 x 1,024 | 5.9 s | 1.3 s |
| GSF height map | 0.67 s | 0.19 s |

Tables and WebP files were identical. The prototype `look()` leaves out the overview picture and the
PNG step, so the real gain is slightly smaller.

### 5. Our readers and codecs hold more bugs than our blocks

895 random programs on real files gave no wrong pixel, table or region. The same study found an HDR
writer whose files often cannot be opened (24 of 40), scientific pictures that come out invisible
and maps drawn upside down. [M0](#m0-right-answers-first) lists them.

### Assumptions I would drop

1. **More blocks is the main gap.** Image kinds, second inputs and one rule for lengths come first.
   Without them, `split` and `measure` would force a change to `objects` later.
2. **An agent can check a picture by looking.** In published tests, vision models count objects in
   photos exactly 12% to 52% of the time and miss most small differences. Text has to do that work.
3. **Universal conversion means every format to every format.** A small set of outputs that keep
   values, position and units covers the need. The hard part is saying what was lost.
4. **Being capable is enough.** The library already did most of what the pilot asked. Nobody saw it.

## The program

```json
{
  "version": 1,
  "open": { "dataset": 0, "channel": 1, "at": { "z": 3 } },
  "steps": [
    { "blur": { "sigma": "0.5 µm" } },
    { "subtractBackground": { "size": 64 } },
    { "threshold": { "above": "li" } },
    { "fillHoles": {} },
    { "split": {} },
    { "objects": { "measure": { "open": { "channel": 0 } } } },
    { "keep": { "area": { "min": 50 } }, "name": "cells" },
    { "outline": {} }
  ],
  "outputs": {
    "table": { "from": "cells", "format": "csv" },
    "picture": { "format": "webp", "maxBytes": 100000 }
  }
}
```

`version`, `open` and `steps` are what `blocks` saves today. `outputs`, image-valued parameters and
length strings are new. Each output names a step with `from`, or takes the last one, and names a
format. `csv` and `json` write the table, and image formats write the picture. A saved program also
records the library version that wrote it, from 0.29 on. It holds no file paths, code, tile sizes,
cache sizes or thread counts.

### Four kinds of image

Every image has one kind. The kind decides which blocks accept it, how it is drawn and how a smaller
copy is made.

| Kind | Made by | Smaller copy | Drawn as |
| --- | --- | --- | --- |
| `color` | Photos, `outline`, `merge` | Average | Stored colors |
| `values` | Scientific files, `gray`, `blur`, `calculate` | Average of the samples present | Gray, with a stated range |
| `mask` | `threshold`, `morphology`, `fillHoles` | Share of marked pixels | Black and white |
| `labels` | `split`, `objects`, `keep` | Nearest | One color per object |

A block that expects a mask and gets values fails and names the missing step. `objects` on `labels`
keeps touching objects apart. Today it would join them again. A mask or label file made by a person
or a model enters with `openImage(file, { kind: 'labels' })`.

### Lengths and positions

- **Window sizes** (`sigma`, `radius`, `size`, `depth`) count pixels of the image that the step
  receives, as if the file had been read at full resolution. Reading a smaller stored level never
  changes their meaning. After `resize` they count resized pixels.
- **Positions and areas** (`region`, `keep` and every table) always count full-resolution pixels of
  the source, before and after `resize`. A table row still works as a `region`. The unreleased
  columns `pixelCount` and `pixelArea` become one, `area`, beside `physicalArea`.
- **Units.** A window size can be a string such as `'1.5 µm'`. It uses the pixel size of the image
  it receives, and fails with a clear message when there is none.
- **`open.region` counts full-resolution pixels at every `level`.** Today it counts level pixels
  when both are set.
- **Smaller levels.** A window below half a sample of the level has no effect there. The step is
  skipped and the report says so. Drawn lines are at least one sample wide. The limit of a half is
  my choice and is not tuned.
- **`exact`.** A result from a smaller level or a resized image has `exact: false`, and its report
  calls every count an estimate.

### Missing samples

A missing sample stays missing. A window uses the samples it has. Pixel math with a missing sample
gives a missing sample. Today, blur with sigma 20 turns 1.2% missing into 10.0% on a height model.
`blur` repeats the edge pixel outside the image, as it does today. Every other block uses only
samples inside the image. The block's description states its rule.

`blur` will reach four sigma in place of three. Together with the repeated edge, that is the default
of scikit-image, so both give the same numbers. The difference is small: 0.03 of 255 levels on a
photo, which moved 3,174 objects to 3,169.

### A second image

One new parameter type, `image`, covers every program that needs a second input. Ten test programs
needed no graph syntax, loop or condition.

```js
const red = openImage('B4.tif')
const vegetation = openImage('B5.tif').calculate({
  formula: '(image - red) / (image + red)',
  with: { red },
})
```

In JSON the value is the name of an earlier step, or a nested program:

```json
{ "mask": { "with": { "steps": [{ "threshold": { "below": "otsu" } }] } } }
{ "calculate": { "formula": "image - before", "with": { "before": { "open": { "file": "before" } } } } }
```

A nested program without `open` starts from the opened image, before any step. A nested `open`
changes only the fields it names, so `{ "channel": 0 }` keeps the dataset and the z position. With
`file`, nothing is inherited.

`open.file` names an entry that the caller supplies, so a saved program never contains a path. When
a chain with a second file is saved, the entry takes its formula name or the parameter name
(`with` or `measure`). If two files use the same name, the next gets a number, such as `with2`.

```js
await run('2026.tif', change, { inputs: { before: '2020.tif' } })
```

Two images must cover the same place:

- If both have map or physical coordinates in the same system, those decide. A shift by whole pixels
  needs no resampling, and the common area is used.
- If only one of them has coordinates, or neither, the sizes must match. Labels of a microscope image
  often have no pixel size. The report says that such a pair was joined by pixel position.
- Otherwise the step fails and gives the `match` step to add as JSON. It resamples one image onto the
  other. Smaller copies of two dates need it when their widths differ, because the pixels of a copy
  are as wide as the full width divided by its own.

Nothing is resampled without being asked for. `calculate` works on each component of color images.

### Values and stored numbers

A file can store numbers with a scale, an offset and a unit. All steps, tables and written files use
the values. A missing sample is left out first, so its marker is compared with the stored number:

- A sample is missing when it equals any marker of the file or lies outside its valid range.
- Numbers of up to 16 bits become float32. They become float64 when |offset| / |scale| plus the
  largest number is over 2^23, because float32 would then join neighbouring numbers. float32 samples
  with an offset and all wider numbers become float64 as well.
- `stored: true` keeps the numbers. A sample outside the valid range then gets the marker of the
  file, because a block or a TIFF knows single values and no range.
- Labels and masks always keep their numbers.

### Automatic values are written down

Every result returns `program`, with automatic choices replaced by the values used, such as a
threshold of 131 for `'otsu'` or the measured display range of an output. Running that program again
gives the same answer on the same version.

## The public interface

### One import

```js
import { inspect, convert, convertMany, openImage, run } from 'purejsimage'
```

The functions on the root are a few lines each and load their code on first use. I tested this
against the present root. A Vite build and a webpack build of an existing JPEG app did not grow, and
a one-file esbuild build grew by 553 bytes of 232 KB. An esbuild build with code splitting writes
about 420 extra files that are never loaded. The release notes would say so.

`purejsimage/convert`, `purejsimage/blocks` and `purejsimage/inspect` are direct entries. Each has
one path. The package's `node` condition picks the version that accepts file paths, so nobody
has to know about `/node`. I tested this in Node.js, esbuild, Vite and TypeScript. The existing
`/node` paths keep working.

`openImage` replaces the unreleased name `open`. In a browser, `open` without an import is
`window.open`. An agent that forgets the import would get a popup instead of an error.

### Opening without waiting

```ts
export function openImage(input: ImageInput, options?: OpenOptions): Opening
export function run(input: ImageInput, program: Program, options?: RunOptions): Opening

/** Usable at once. Awaiting it opens the file and reports a bad file or selection early. */
export interface Opening extends Chain, Promise<Chain> {}

export interface OpenOptions extends InspectionOptions, OpenSelection {
  readonly kind?: 'color' | 'values' | 'mask' | 'labels'
  /** Use the numbers of the file, and not the values that they mean by its scale and offset. */
  readonly stored?: boolean
  /** Keep the file open and up to this many bytes of finished work between calls. Default 0. */
  readonly cacheBytes?: number
}
export interface RunOptions extends InspectionOptions {
  readonly inputs?: Readonly<Record<string, ImageInput>>
  readonly blocks?: readonly Block[]
  readonly cacheBytes?: number
}
```

`ImageInput` is everything that `inspect` accepts today: a `File`, `Blob`, bytes, `URL`, an
`ImageSource` and, in Node.js, a path. `InspectionOptions` holds `name`, `companions`, `reader`,
`limits` and `signal`, as today.

- `await openImage(file)` still works. Two of eight pilot runs forgot an `await` and got "is not a
  function". A small prototype of this shape type-checks, runs with and without `await`, and reports
  a missing file in both cases.
- A wrong option, block or parameter throws at once. A problem with the file is reported by the
  first result, or by awaiting the opening. An opening that is never used reports nothing.
- Without `cacheBytes`, nothing stays open between results and `close()` is not needed. With it, all
  chains from one opening share the file and the cache, and `close()` on any of them closes all.

### Results

```ts
export interface Chain {
  // One method for each block, plus as(name) and use(block, parameters).
  table(options?: ResultOptions): Promise<Table>
  file(options?: OutputOptions & ResultOptions): Promise<FileResult>
  file(options: OutputOptions & SinkOptions): Promise<ResultFacts>
  pixels(options?: ResultOptions): Promise<PixelsResult>
  /** Numbers for a model: `(sample * scale - mean) / std`. */
  pixels(options: ModelOptions & ResultOptions): Promise<ModelInput> // data has the type asked for
  look(options?: LookOptions): Promise<LookResult>
  /** The named outputs of the program, or the ones given here, all from one read. */
  results(outputs?: Outputs): Promise<Readonly<Record<string, FileResult>>>
  /** Tiles at any zoom. See "Large images". */
  view(options?: ViewOptions): Promise<ImageView>
  /** What each step made, as it finishes. The playground and look() both use this. */
  trace(options?: TraceOptions): AsyncIterable<StepReport>
  /** What will be read, how often and with how much memory. Reads headers only. */
  explain(): Promise<ProgramPlan>
  toJSON(): Program
  close(): Promise<void>
}

/** The "show" and "write" fields of a convert recipe. */
export interface OutputOptions {
  readonly range?: 'auto' | readonly [number, number] // in the unit of the samples
  readonly palette?: 'grayscale' | 'viridis' | 'magma' | 'plasma' | 'inferno'
  readonly background?: string
  readonly format?: 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'tiff' | 'cog' | 'npy'
  readonly accept?: readonly ('jpeg' | 'png' | 'webp' | 'gif' | 'avif')[]
  readonly quality?: number
  readonly lossless?: boolean
  readonly maxBytes?: number
  readonly maxBase64Bytes?: number
}
/** Tables need csv or json. `from` is the name of a step, and the last step is the default. */
export type Output = { readonly from?: string } & (OutputOptions | { readonly format: 'csv' | 'json' })
export type Outputs = Readonly<Record<string, Output>>

export interface ResultOptions {
  readonly signal?: AbortSignal
}
/** `file()` and `convert` return bytes, or write to a sink and return the facts only. */
export interface SinkOptions extends ResultOptions {
  readonly sink: ImageSink
}

export interface ResultFacts {
  readonly program: Program // automatic values filled in
  readonly exact: boolean
  readonly report: string // plain text, see "Checking a result"
  readonly changes: readonly Change[]
}
```

Results requested together share one read:

```js
const [table, picture] = await Promise.all([cells.table(), cells.outline().file()])
```

This needs no new call. Requests made in the same turn of the event loop are planned together. The
prototype read a file once for three results, and a failing request did not affect the others.
Stopping one of them with its `signal` rejects that one, and reading stops when all are stopped.

An agent often writes one `await` after another, and those share nothing. When a result repeats a
read that took over a second, its report says "Read again. Ask for results together to read once."
`explain()` shows what is shared.

### A chain works wherever a file does

`convert`, `inspect`, `view` and every `image` parameter accept a chain:

```js
await convert(cells.outline(), { format: 'avif', width: 800 })
```

The program runs at its own resolution first, and then the picture is made smaller. `convert` never
picks a smaller level under a program, because that would change its result. With a chain, the
recipe takes only the size, show and write fields.

GDAL has the same idea: a saved pipeline opens as an image in every GDAL tool. It removes the need
for special calls between our parts.

### Small builds

The short imports load readers when a file needs them. A page that must be one file cannot do that,
and the simple version grew to 4.1 MB in the pilot. For that case:

```js
import { createTools } from 'purejsimage/tools'
import { pngCodec } from 'purejsimage/codecs/png'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const { openImage } = createTools({ codecs: [pngCodec], readers: [gsfReader] })
```

It contains every block, every result, views and `convert`, but only the formats that are passed
in, and it loads no code later. A given reader goes before the codecs.

A page that only draws one map can use `gsfReader` and `pngCodec` without these functions. The
[guide](../browser-support.md#build-a-page-that-is-one-file) has both examples. Sizes of one file
with GSF and PNG, minified by esbuild, on 2026-12-22:

| Page | Raw | Gzip |
| --- | ---: | ---: |
| The reader and a canvas | 49 KB | 16 KB |
| The reader and `pngCodec` with `createImageLibrary` | 268 KB | 95 KB |
| `createTools` with `openImage`, `run` and `convert` | 795 KB | 304 KB |
| The short import, with every format | 4,383 KB | 1,501 KB |

The package also gains `dist/cdn/`, a
prebuilt module for `<script type="module">`, with photo conversion first and other parts loaded on
use. `unpkg` and `jsdelivr` point to it. Today, unpkg serves the Node.js entry and the browser path
on jsDelivr returns 404.

### Errors

Every error names the step, the cause and a fix, as now. Two additions:

- **Known other names.** Each block lists names that people try, such as `crop` for `region` or
  `grayscale` for `gray`. The chain, the JSON check, the command line and the docs search all answer
  with the right block. Today, `chain.crop()` says "is not a function".
- **A complete suggestion.** An error that asks for a choice carries `suggested`, a full recipe or
  program that would run.

## Convert

`convert` is the short form of a program with a fixed order: select, turn upright, crop, resize,
show as colors, write. The first three become `open`, `resize` is a block, and the rest are output
options. Measured values are averaged before they become colors, so TIFF and PNG output share one
path.

```js
await convert(photo, { format: 'avif', width: 1200 })
await convert(slide, { format: 'jpeg', width: 1024 })
await convert(heights, { format: 'png', palette: 'viridis', range: [0, 850] })
await convert(landsat, { format: 'cog' }, { sink })
await convert(screenshot, {
  accept: ['png', 'jpeg', 'webp'],
  width: 1568, height: 1568, maxPixels: 1_200_000, maxBase64Bytes: 400_000,
})
```

### The recipe

| Group | Fields | Notes |
| --- | --- | --- |
| Select | `dataset`, `axes`, `at`, `channel`, `component`, `frame`, `region` | Same names as `inspect`. `region` uses upright full-resolution pixels |
| Show | `range`, `palette`, `background` | `range` is in the unit of the samples. Default is the 1st to 99th percentile in gray |
| Size | `width`, `height`, `maxPixels`, `fit` | Never enlarges. `fit` is `inside`, `cover` (from the center), `contain` or `fill` |
| Write | `format` or `accept`, `quality`, `lossless`, `maxBytes`, `maxBase64Bytes` | The command line takes `format` from the file name |
| Choose | `choose` | `'ask'` by default. `'suggested'` takes the suggested plane and reports it |

Three fields change from the approved recipe. `as` is gone, because two rules replaced five.
`format` is optional when `accept` is given. `level` moves out of the recipe, because `convert`
picks the level from the output size and reports it. A file name, `reader`, `companions`, `limits`,
`signal` and `sink` go in the third argument.

### Which engine reads the file

1. A file is a picture when a picture codec accepts it and it holds colors, a palette, or gray with
   8 bits or fewer. It is shown as stored.
2. Everything else is measured data and is shown with a range. That includes 16-bit gray, which
   would come out almost black as a picture. `range` or `palette` forces data.

Both routes decoded identical samples on the 203 local picture files up to 30 MB. The photo route
stays, because it uses the reduced-size JPEG decode and takes half the time.

### Results

```ts
export interface ConvertFacts extends ResultFacts {
  readonly mimeType: string
  readonly size: number
  readonly width: number
  readonly height: number
  readonly kind: 'color' | 'values'
  readonly unchanged: boolean
  readonly recipe: ConvertRecipe // with every default and measured value
}
export interface ConvertResult extends ConvertFacts {
  readonly bytes: Uint8Array
}
export type ConvertInput = ImageInput | Chain
export function convert(input: ConvertInput, recipe: ConvertRecipe, options?: ConvertOptions): Promise<ConvertResult>
export function convert(input: ConvertInput, recipe: ConvertRecipe, options: ConvertOptions & SinkOptions): Promise<ConvertFacts>
export function convertMany<K extends string>(input: ConvertInput, recipes: Readonly<Record<K, ConvertRecipe>>, options?: ConvertOptions): Promise<Readonly<Record<K, ConvertResult>>>
export function explainConvert(input: ConvertInput, recipe: ConvertRecipe, options?: ConvertOptions): Promise<ConvertPlan>
```

`ConvertRecipe` is the table above with `version?: 1`. `ConvertOptions` is `InspectionOptions` plus
`codecs`. `ConvertPlan` is `ConvertFacts` without `size`, plus the reads and memory from
`explain()`.

`convertMany` makes several files from one decode. Four outputs of a 24 MP photo took 1.6 to 2.0 s
together and 3.3 to 4.1 s one by one. It runs on the existing `variants()`.

### What was lost

`changes` says what the output no longer carries. It comes from the plan and does not read the
header twice.

| Code | When |
| --- | --- |
| `VALUES_TO_COLORS` | Measurements became display colors. Gives the range, unit and share clipped |
| `PRECISION_REDUCED` | For example 16 bits became 8 |
| `ALPHA_FLATTENED` | Transparency was filled |
| `FRAMES_DROPPED`, `PLANES_DROPPED`, `DATASETS_DROPPED` | The file holds more than the output |
| `PICTURES_DROPPED` | A gain map, a second picture or the smaller sizes of an icon were left out |
| `PARTS_NOT_DRAWN` | Effects, blending or inks of a PSD were left out |
| `UNITS_DROPPED`, `POSITION_DROPPED` | Pixel size, map position or no-data value was left out |
| `METADATA_DROPPED`, `METADATA_NOT_CHECKED` | EXIF, ICC and XMP. "Not checked" is used until every codec can say what it holds |
| `LEVEL_USED`, `QUALITY_CHOSEN`, `TURNED` | What `convert` decided |
| `VALUES_SCALED`, `VALUES_CLIPPED`, `MISSING_SAMPLES` | Only from `pixels` with a `type`: numbers were scaled, cut off at 0 or 255, or filled where no sample exists |
| `BLANK_OUTPUT` | Every pixel has one value, or all are transparent |
| `SOURCE_SHORTENED` | A JPEG is damaged, or a DICOM file calls itself lossless and its JPEG 2000 data was shortened. Only decoding shows it, so a plan does not say it |

### When a file needs a choice

387 of 879 valid local files stop with a request for a choice. Today's message does not say which
would work. `convert` returns all choices and a complete `suggested` recipe:

```json
{
  "code": "CHOOSE_DATASET",
  "message": "This file has 2 images. Set \"dataset\" to 0 (cells, 512 x 512) or 1 (heights, 256 x 256, nm). Another dataset holds one line or one value: wavelength.",
  "choices": [
    { "dataset": 0, "name": "cells", "size": [512, 512], "axes": { "z": 7, "channel": 4 } },
    { "dataset": 1, "name": "heights", "size": [256, 256], "axes": {}, "unit": "nm" }
  ],
  "suggested": { "format": "webp", "dataset": 0, "at": { "z": 3 }, "channel": 0 }
}
```

In the prototype, 52% of valid files converted at the first try and 87% after following one
suggestion. Without the 53 files that hold only a spectrum, it was 93%.

One choice is made without asking: the main picture of a slide among its label, overview and
thumbnail pictures. The report names it.

### Unchanged files

With `accept`, a file that already fits is returned byte for byte, with `unchanged: true`. It fits
when its format is accepted, it has one frame, is upright, is not CMYK and is within every limit. A
file with a GPS position is never returned as it is, so privacy does not depend on file size. It is
written again without its metadata, like every other output.

For the other files:

- The format comes from the image. The share of pixels equal to their left neighbour was 0.66 to
  0.93 on screenshots and logos, and 0.02 to 0.17 on photos. Above 0.5, PNG is tried first.
- Quality goes down before size. On five screenshots, an OCR tool kept 88% of the words at JPEG
  quality 50 and 33% when the picture was shrunk to 0.6 MP.
- No vendor limits are built in. They change, so the caller gives the numbers.

### Outputs that keep values

| Format | Milestone | Keeps |
| --- | --- | --- |
| NPY | M2 | Any sample type, little-endian, stacks |
| TIFF, with GeoTIFF tags when the source has a position | M2 | Sample type, position, coordinate system, no-data, pixel size |
| COG | M2 | The same, with overviews |
| OME-TIFF, OME-Zarr 0.5 | M6 | Several planes, channels and pixel sizes |

One 447-line prototype wrote all of them from tiles. rasterio, tifffile and zarr read back equal
values. COG overviews average 2 x 2 samples, which differs from GDAL at odd sizes, and the docs will
say so. `ImageSink` needs an optional `patch(offset, bytes)`, because a TIFF header is finished
last.

### Command line

```sh
purejsimage convert photo.jpg photo.webp --width 1024 --max-bytes 100000
purejsimage convert stack.lif plane.png --dataset 0 --at z=3 --channel 1
purejsimage convert big.tif big.cog.tif --format cog
purejsimage run cells.json slide.ndpi --out table=cells.csv --out picture=cells.webp
purejsimage look cells.json slide.ndpi look.png
purejsimage compare before.png after.png
purejsimage blocks split
```

`run --plan` is a published command for measurement jobs. It keeps working. `run` with a program
file as its first argument is the new form.

`purejsimage --help` has one line for each command, and `purejsimage COMMAND --help` its flags. A
wrong flag is named with the nearest one.

Exit code 0 is success, 1 is failure, 2 means a choice is needed (with `suggested` on standard
output) and 3 means that an [`expect`](#checking-a-result) step failed.

## Blocks

### The set

Names follow what `convert` already uses and what other tools call the same thing. One block does
one job, so a guess has one right answer.

| Milestone | Block | Correct means |
| --- | --- | --- |
| M2 | `component({ index })` | Exact |
| M2 | `resize({ width, height, fit })` | Pipeline bytes for photos. Pillow float images within 1e-6 of the range for values |
| M3 | `threshold({ above, below })`: a number, `'otsu'`, `'li'` or `{ deviations: 3 }`, which is the median plus three noise deviations. Both numbers together mark what lies between | Exhaustive search in NumPy, scikit-image Li. Equal for integers |
| M3 | `calculate({ formula, with })` | NumPy, exact in float64 |
| M3 | `mask({ with })`. Outside becomes missing | NumPy, exact |
| M3 | `median({ radius })` | `numpy.nanpercentile` on windows, exact |
| M3 | `morphology({ operation, radius })`: dilate, erode, open, close | SciPy, exact |
| M3 | `subtractBackground({ size })` for uneven light, or `({ surface: 1 })` to `3` for tilt | NumPy cell percentiles and least squares, 1e-6 of the range |
| M3 | `fillHoles({ maxArea })` | `binary_fill_holes`, exact |
| M3 | `split({ depth })` | Reconstruction and watershed. Same number of parts per object, 99% of pixels |
| M3 | `objects({ measure, connectivity })`. Adds mean, minimum and maximum | `ndimage.mean`, 1e-12 relative |
| M3 | `keep({ area: { min, max }, touchingEdge })`, or any column of the table. Comes after `objects`. Object numbers do not change | Exact |
| M3 | `match({ with })`: resample onto the grid of another image in the same coordinate system | rasterio |
| M3 | `project({ axis, method })`: maximum, minimum or mean over z or time | NumPy, exact |
| M3 | `compare({ with })`. On labels it gives matched, missed and extra objects and F1 | scikit-image difference, similarity and label overlap |
| M3 | `expect({ rows, marked })` | Always runs, whatever output is asked for. Fails with the report |
| M6 | `flip({ direction })`: `'horizontal'` changes left and right, `'vertical'` top and bottom | Pillow `transpose`, exact. Objects have the same table before and after it |
| M6 | `rotate({ degrees })`, clockwise. Other angles than multiples of 90 use bilinear samples on a larger canvas with missing corners. Masks and labels take the nearest pixel | Pillow `transpose`, exact. Other angles: SciPy `map_coordinates`, 1e-6 of the range for values, one level for colors, and the photo pipeline |
| M6 | `sharpen({ sigma, amount })`: the image plus `amount` times its difference from a blurred copy | scikit-image `unsharp_mask` with a repeated edge, 1e-6 of the range. Colors: one level, also from `sharpen` in the photo pipeline |
| M6 | `matchColor({ with })`: each channel gets the histogram of the same channel in `with` | scikit-image `match_histograms`. Colors of 8 and 16 bits: exact after rounding. Measured whole numbers of 8 and 16 bits: exact, stored as float32. Other values are counted in 65,536 bins: half of all pixels within 1e-3 of the distance between percentiles 25 and 75. A few far values can differ more, up to 1.5% of the range on the test images. The report then gives their number and a bound |
| M6 | `merge({ red, green, blue, cyan, magenta, yellow, gray, ranges })`: up to seven images as light of one color each. `ranges` has black and white for each, or percentiles 1 and 99 are used | NumPy: sum of `rescale_intensity` times the color, one level |
| M6 | `overlay({ with, opacity, color, palette, range })`: a mask in `color`, objects in their own colors, or values in a palette, over this image | scikit-image `label2rgb` and NumPy blending, one level |
| M6 | `montage({ images, columns, labels, gap, size, background })`: a list of images in rows. `size` is the longest side of each | Pillow `paste`, exact outside the labels |
| M6 | `text({ text, position, size, color })` | matplotlib (Agg) draws the same strokes. Mean difference under one level, and every letter is looked at |
| M6 | `scaleBar({ length, position, size, color })`. Without `length`, the longest 1, 2 or 5 times a power of ten that fits in a quarter of the width | Length in pixels from rasterio and tifffile pixel sizes, within half a pixel |

`project` needs the whole axis, so `at` accepts `'all'`: `openImage(stack, { at: { z: 'all' } })`.
`outline` gains `color` and `fill`. `statistics` passes its image through and adds a table.
`objects` and `keep` give both a table and a label picture.

Rules for the M6 blocks:

- **Positions.** After `flip` and after a turn by a multiple of 90, positions, axes and the table
  still refer to the source, so `region` and `outline` keep working. After another angle they count
  pixels of the turned picture. A table that was made before stays as it is.
- **A second image after a turn.** When it starts from the file again, a step turns it like the first
  image, so that equal positions lie on each other. No pixel is resampled, and the report says it.
  Two files without a position keep the order of their pixels, because one may have been turned to
  make it fit.
- **Pictures.** `merge`, `overlay`, `montage`, `text` and `scaleBar` give 8-bit colors. They draw a
  map with north at the top, as a file is drawn. A table passes through them.
- **Lists of images.** `merge` and `montage` name every image, also the one before the step. A step
  whose image is not used is an error, because that is nearly always a mistake.
- **Sizes of letters, lines and gaps** count pixels of the picture that the step gives. They are not
  sizes of things in the image, so a smaller stored level does not make them unreadable. Without
  `size` they follow the size of the picture.
- **Smaller levels.** With `size`, `montage` reads an opened image from the smallest stored level
  that has enough pixels, and names it in the report. A program among the images runs at the level
  that it names, because another level would change its result.
- **Clipping.** `merge` and `overlay` report the share of samples outside the range. Measured
  ranges and lengths are saved as numbers in the program.

Choices behind this list:

- **No `'auto'` threshold.** The approved example has one. No rule won on every kind of image, and
  Otsu always cuts an image in two, even when it is mostly background. `'auto'` gets an error that
  explains the three rules in one line each.
- **`calculate` instead of `add`, `subtract`, `multiply` and `divide`.** The library already has a
  safe formula parser with `abs`, `sqrt`, `log`, `exp`, `min`, `max` and `pow`. Agents write
  formulas well.
- **`keep` instead of `removeSmall`.** Dropping small objects before or after splitting gave the
  same F1 within 0.005. One block after `objects` covers size, brightness and edge contact.
- **Display range is an output option.** An early draft had a `show` step. As an option it can be
  written down in the saved program without changing what `pixels()` returns.
- **`subtractBackground`, never `removeBackground`.** A web developer reads the second as cutting a
  person out of a photo.
- **`morphology` has the operation as a parameter.** Separate blocks would include one named `open`.

Later candidates, chosen from the agent tests: `reproject`, `align`, `peaks`, `edges`, `histogram`,
`profile`, `terrain`, `stitch`, `localContrast`, `findImage`, `warp`, and a sharpness measure.

What we may claim about counting: "separates touching round objects and shows you the outline". The
docs will not say "counts cells". The evidence is one labelled image.

### How a block is written

One folder for each block:

| File | Holds | Loaded |
| --- | --- | --- |
| `block.ts` | Name, purpose, parameters, accepted kinds, reach, other names, one example | Always. About 155 bytes gzipped |
| `kernel.ts` | The loops, on plain typed arrays | When a program uses it. 0.3 to 2.0 KB gzipped |
| `check.py`, `check.json` | The independent answer and its tolerance | Tests only |

The folder listing generates the types, chain methods, guide page, search index and test list.
Adding a block touches one folder and generated files.

`defineBlock` stays public for custom blocks with a plain loop. Global and two-image kernels stay
internal until the agent tests show a need.

### Checking a result

`report` is plain text. It costs an agent little and exposes bad results better than a picture does:

```text
Input 6000 x 4000 color photo. Read at full size.
1 threshold above 200: 15.4% marked
2 objects: 27,401 found. Median 3 px. The largest holds 46% of the marked area. 172 touch the edge.
CHECK 78% of the objects are under 10 px. This is usually noise. Blur first, or use keep.
CHECK One object holds 46% of the marked area. It may be background or several touching objects.
```

The report depends on the steps alone. A table, a picture and a file of the same steps have the same
lines. A file adds a line about its size and lines about what it no longer carries.
`look({ region })` reads only that part, so its share of marked pixels says "in the part that is
shown". When the working memory has no room for these findings, the report says that instead.

`CHECK` lines are advice, at most one of each kind. The
[block reference](../block-reference.md#check-lines) lists the kinds and their limits. The first
limits were guesses and failed a test on 60 new programs. The changed ones were chosen on those 60
and tested on 60 others. The [results](image-programs-evidence.md#check-lines) name what they still
miss. Color read as gray is a plain line now, and a `CHECK` only when gray hides color differences.

`look()` changes in three ways. The picture stays within 1,568 px a side, so that common models do
not shrink it. Objects in the last panel carry their row numbers, up to 60. `look({ step, region })`
shows one step at one image pixel per picture pixel.

`compare` returns numbers first: share of pixels that differ, mean and largest difference, a
similarity score and the five largest changed rectangles. Its image shows A, B and the difference.

`expect` turns a saved program into a check for new files:

```json
{ "expect": { "rows": { "min": 40, "max": 80 } } }
```

## One engine

The engine is internal. Programs and the public interface do not show it, so it can change later.

### Two parts

A test with four very different programs showed that one kind of part is not enough and two are:

```ts
/** Answers any rectangle. */
interface EngineImage {
  readonly key: string // source, selection and every step so far
  readonly width: number
  readonly height: number
  readonly kind: 'color' | 'values' | 'mask' | 'labels'
  readonly place: Place // position and pixel size, to match two images
  readonly tile?: readonly [width: number, height: number] // how the file stores it
  readonly forward?: boolean // going back means decoding again
  readonly inputs: readonly EngineImage[]
  readonly values: readonly EngineValue[] // must be finished first
  needs(area: Area, input: number): Area
  compute(area: Area, inputs: readonly Tile[], values: readonly unknown[], signal?: AbortSignal): Tile | Promise<Tile>
}
/** Needs one pass over a whole image, from top to bottom. */
interface EngineValue<T = unknown> {
  readonly key: string
  readonly needs: readonly EngineValue[]
  readonly image?: EngineImage
  readonly bytes: number // expected memory
  begin(needs: readonly unknown[], grow: (bytes: number) => void): Scan<T>
}
interface Scan<T> {
  add?(tile: Tile): void | Promise<void>
  finish(): T | Promise<T>
}
```

| Step | Becomes |
| --- | --- |
| `blur`, `calculate`, `mask`, `median` | An image with one or two inputs |
| `'otsu'`, `'li'`, background, display range | A value, and an image that uses it |
| `fillHoles`, `split`, `keep` | A value made from object outlines, and an image drawn from it |
| Table, output file, all pixels | A value |

The prototype engine is 634 lines and 3.6 KiB gzipped. It holds no block name and no format name.
I expect 12 to 18 KiB when it is complete.

### The plan comes first

The engine walks through the whole job without reading pixels, and then does it. For 24 MP the walk
takes 10 to 24 ms. `explain()` prints it:

```text
Pass 1: histogram of blur, otsu level
Pass 2: objects, table
Pass 3: jpeg file
Decoder starts: 3. Repeated work: 23.7 megapixels. Memory is short: 128 MiB.
```

- **It decides what to keep.** The plan knows when each tile is used next, so the tile that is
  needed last is dropped first. This replaces all cache rules from the earlier prototypes.
- **It refuses bad jobs before reading.** The 24 MP photo with a limit of 64 MiB would start the
  decoder 65 times. The prototype printed that, ran anyway and failed. The engine must stop with an
  error that names a larger limit or a smaller region. I would refuse above eight starts.
- **It is tested.** Planned work equals real work in all 60 random programs. Checked. When memory is
  short, real work was about 2% higher, because the number of objects is not known beforehand.

### Files are the weak part

The largest gains came from one fact, the shape in which a file stores its pixels. With it, a 24 MP
JPEG was decoded once in place of 23 times. Tiles of an NDPI slide took 2.3 s, and 10.6 s without it.
We have 188 scientific readers, and the engine cannot ask them for that shape today. For the NDPI
test it was typed in by hand. This is the largest hidden cost of the plan.

A plan can also be wrong about a reader. For a photo turned by EXIF, the plan showed no decoder
start and the reader decoded twice. Checked. So M1 has these rules:

1. A reader states its tile shape and whether it can go back. The common formats come first.
2. Every source counts the tiles that it really decoded. A test compares that count with the plan.
3. For a reader that states nothing, `explain()` says "decoding is not known". It never guesses.

### Photos

When a program starts with `resize` on a photo, the present photo pipeline does that step and the
engine reads its rows. That keeps the reduced-size JPEG decode. The prototype got the shape of a
turned photo wrong until it called `autoOrient()` first, so this has its own test.

### Memory and shared work

- One limit covers tiles, work in progress and results. It is not the size of the process. With a
  limit of 64 MiB, the process still used 140 to 300 MiB.
- Two requests for the same tile share the work. It stops when nobody waits for it any more.
- Without `cacheBytes`, everything is released when a request ends.

### One engine for the playground too

An earlier prototype had a second, direct engine for the slider. It is not needed. A new blur length
on a 1.5 MP picture took 172 ms in the engine and 185 ms with direct calls of the same loops.
Checked.

### Not solved yet

- `subtractBackground` in a view of smaller levels stops with an error.
- Making a smaller level averages missing samples as if they were numbers.
- Some values stay in memory until a view closes.

The first two belong to M4 and the last to M1.

## Large images

`chain.view()` gives tiles of any file and program at any zoom:

```ts
export interface ViewOptions {
  readonly tileSize?: number // default 256
  readonly store?: 'memory' | 'disk' // disk is opt-in: browser private storage or a temporary file
  readonly signal?: AbortSignal
}
export interface ImageView {
  readonly width: number
  readonly height: number
  readonly tileSize: number
  readonly kind: 'color' | 'values' | 'mask' | 'labels'
  readonly pixelSize?: { readonly x: number; readonly y: number; readonly unit: string }
  /** Level 0 is full size. Each next level is half. Missing levels are filled in. */
  readonly levels: readonly ViewLevel[]
  tile(at: { level: number; x: number; y: number; signal?: AbortSignal }): Promise<ViewTile>
  close(): Promise<void>
}
export interface ViewLevel {
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly columns: number
  readonly rows: number
  readonly source: 'stored' | 'reduced'
  /** False when a program ran on smaller samples. */
  readonly exact: boolean
}
export interface ViewTile {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8ClampedArray
  pixels(): PixelsResult // the exact samples
}
```

The prototype ran in Chrome with local files, no image server and nothing prepared. One run each:

| File | First complete picture | Next tiles, median and 95th percentile |
| --- | ---: | ---: |
| 6.9 GB NDPI, 19 gigapixels | 1.1 s | 21 and 76 ms |
| Leica SCN | 0.4 s | 21 and 36 ms |
| Landsat COG, 60 MP | 0.2 s | 14 and 19 ms |
| 24 MP JPEG | 2.3 s | 4 and 9 ms after its pyramid is built |
| Blur, threshold and outline on the NDPI | about 1 s for a window | 40 to 57 ms per tile |

In Node.js, the first NDPI picture needed 7.7 MB of the 6.9 GB.

Rules:

1. **A zoomed-out program is a preview.** Its levels have `exact: false`. The viewer shows
   "Preview at 1/8 size". No table comes from a view. Counts come from `table()` on a named region.
2. Whole-image values, such as an Otsu threshold and the display range, are chosen once for a view,
   so tiles cannot differ from their neighbours.
3. A file without levels is read in this order: scaled decode for a first picture, region decode for
   what is on screen, then one pass that builds the missing levels.
4. Decoded source tiles are kept, up to 64 MiB by default. Newest request first. A cancelled tile
   that others need is still finished.
5. Each level is exactly half of the one before it, and a stored level is used only where it fits.
   Two Landsat files have stored levels of 59.9925 and 59.9923 m, which would never match.
6. `fillHoles`, `split`, `objects` and `keep` need the whole image. The first tile of a level then
   waits for one pass over that level. Where the pass is over the limits, as on a whole slide, the
   tile fails and the message says to add a `region`.
7. Memory for a view is reserved before decoding, so it is refused at once or it works.
8. Memory is the default store. A 121 MP photo needs about 460 MiB of levels, so above 40 MP the
   call explains the disk option.

A plain canvas viewer took 112 lines plus 82 for its worker. OpenSeadragon, deck.gl and Leaflet took
14 to 20 lines each. All four ship as tested examples. MapLibre waits for a `reproject` block.

A view is also an OME-Zarr store, without writing files: `zarrStore(view)` from
`purejsimage/blocks`. GDAL 3.12.2 and zarr-python 3.4.2 read the 88 programs of the check files
through it with no difference at full size, and GDAL a window of a blurred 1.4 gigapixel slide.
When a photo starts with `resize`, the full-size view uses the same filter as `pixels()`. Smaller
levels are previews. A turned photo groups pixels in storage order before turning, so an odd edge
can move.

### What a smaller copy keeps

The view copies the source `Step` before running the blocks. It starts with the whole step so a new
field stays with the copy by default.

| Fields | What happens to them |
| --- | --- |
| `image` | Change the size, key, reader and pixel spacing. A mask becomes a share. The copy has its own pixels, with no reference to the original strips or associated colors. |
| `layout` | Change the lengths, centres, offsets, scale and step of each axis. Keep the axis order and units. |
| `components`, `ranges` | Keep both except for mask shares. These run from 0 to 1 and use NaN for missing samples. |
| `stored`, `meaning`, `map`, `southFirst`, `others` | Keep the file's sample type, interpretation, map, row order and other axes. |
| `notes`, `advice`, `automatic`, `counted`, `checks` | Keep the source report and conditions. Later blocks make their own choices and counts. |
| `table`, `found`, `objects`, `runs`, `measured` | Drop results that describe a different grid. |
| `earlier`, `planes` | Drop references to other images at the old size. The view handles each plane separately. |
| `smaller` | Drop the file's photo reader. Only the full level can use it for a first resize. |

For example, on a 2 m grid a 40 m bar covers 20, 10 and 5 pixels at the first three levels.
Each note names the level where the bar was drawn.

### Counting work during a fling

The M4 goal counts all decodes, including useful ones. It gives no route or frame spacing.
The second audit requested 30 screens of 4 by 3 tiles on Hamamatsu-1, starting at tile (5, 8)
and moving four tiles to the right each time. Each tile was 256 pixels square at full size.
The next screen cancelled the previous one. Without cancellation the 360 tiles needed 864 JPEG
restart intervals. Each interval covers 3,840 by 8 pixels, so several tiles can share one.

These are three runs at each spacing. An interval was useful if any delivered tile used it,
even on a later screen. Waste is the share of decoded intervals that no delivered tile used.
Every last screen delivered all 12 tiles.

| Runtime | Spacing | Tiles delivered out of 360 | Intervals decoded out of 864 | Useful | Wasted | Waste |
| --- | --- | --- | --- | --- | --- | --- |
| Node.js | 16 ms | 246 to 247 | 800 | 800 | 0 | 0% |
| Node.js | 50 ms | 326 to 334 | 864 | 864 | 0 | 0% |
| Chromium worker | 16 ms | 26 to 40 | 416 to 448 | 224 to 256 | 160 to 224 | 38.5% to 50% |
| Chromium worker | 50 ms | 231 to 245 | 832 | 800 | 32 | 3.8% |

Node.js can finish work before its timer runs. A worker can finish a tile before receiving a
cancellation while the page has already moved on. No run met the 10% goal on this route.

## The website

One app replaces separate tools. The addresses stay, because people search for them, and each opens
the same page in a different state.

| Address | Starts with |
| --- | --- |
| `/tools/image-inspector/` | A file, no steps, facts open |
| `/convert/` | A file and the output panel: format, size, limits, what will be lost |
| `/playground/` | A sample and a program |
| Docs examples | "Open in playground", made from the program that the docs test runs |

**The page.** Steps on the left with a small picture each. The picture in the middle with the table
below. Code on the right. On a phone the picture stays at the top with tabs under it. It uses
`view()` for the picture and `trace()` for the steps.

**What makes it good:**

1. The picture answers the hand. In the prototype, a slider on a 12 MP photo changed the picture in
   17 to 40 ms (median), at 480 px while moving. The rule: let short runs finish, keep only the
   newest change, stop a run after 150 ms. Stopping on every change showed almost nothing.
2. The preview appears first and the exact result replaces it. The label always says which one is
   shown.
3. Threshold shows a histogram with the kept part colored.
4. A table row and its object select each other.
5. Every automatic choice is listed with a button that turns it into a step.
6. A failed step shows its message and the picture before it.
7. Copy as link, JavaScript, JSON or command. Links and JSON load back.

**Links.** `/playground/#v1=` and compressed JSON, or `#program=` and plain JSON, which an agent can
write by hand. The part after `#` never reaches a server. A link never runs code and never fetches
an address before a click. A `look()` PNG carries its program, so dropping it on the page restores
the steps.

**Agents.** Status, report, table and errors are ordinary page text. `window.playground` offers
`describe()`, `run(program)`, `report()` and `link()`. WebMCP can wrap these when browsers ship it.

**Demonstrations**, all live, on files that we host:

| Demonstration | For | Milestone |
| --- | --- | --- |
| Drop any file, see it, copy the code | Everyone | M5 |
| Fit a screenshot into an AI model's limits, with the text still readable | Web developers | M5 |
| Find the bright objects in a galaxy photo | Web developers | M5 |
| Measure a height map in real units | Scientists | M5 |
| Count nuclei beside human labels, with misses and extras shown | Scientists | M5 |
| Zoom a slide over HTTP while a program runs on it | Both | M5. Needs a slide on a host with range requests |
| Vegetation change between two satellite dates | Maps | M5 |

The resize page stays until `resize` and the output panel are in the app. Resizing is what most web
developers come for.

The page has no framework, node editor, code editor, account or saved project. The prototype page is
17.5 KB gzipped without the library.

## Agents

An agent meets the package in this order, so each layer has a budget:

| Layer | Content | Budget |
| --- | --- | ---: |
| npm description | "Read, convert, measure and draw images in Node.js and browsers: JPEG to DICOM, CZI, Zarr, FITS and GeoTIFF. No native code. Read AGENTS.md first." | 200 characters |
| `package.json` | Exports as patterns, so that printing it does not hide everything else. It is 78 KB today | 15 KB |
| `AGENTS.md` and an identical `CLAUDE.md` in the package | The formats by name, one import, three examples, the commands, three checks | 2.5 KB |
| `docs/index.md` | One line per block, option and format, made for `grep` | 8 KB |
| `docs/convert.md`, `docs/blocks.md`, `docs/inspect.md` | One complete program first, then options | 10 KB each |
| README | For people: tables of formats, capabilities, speed and components, two charts, lists of links, references and citation. One code example, which converts a photo, and the results of the agent test. The maintainer asked for tables on 2026-12-22 after seeing a 15 KB version with four examples, and for the example and the test results after a review. The section for agents is a short text to paste into an agent, with a link to a Markdown guide for each kind of image | 45 KB, from 123 KB |
| `llms.txt` on the website | Links in the same order | 8 KB, from 122 KB |

Every example in these files runs in CI from the packed tarball. The files describe the library and
give no orders, because instructions in packages are a known attack path. One optional skill goes in
the repository. `describeBlocks()` stays as data. At 40 blocks it would cost about 6,000 tokens in
every request, so nothing should send it as tool definitions.

## Verification

A check that uses only our own code cannot find our own mistakes. The JPEG error was the same at
every tile size.

1. **Answers from other software.** One JSON file per input with the program, expected rows, five
   sample points, sums, tolerance and the tool that produced them. 25 checks took 19.5 KB. The
   generator scripts are committed. CI never runs Python. Lossy inputs need two tools.
2. **Signed difference.** Checks report the mean difference as well as the largest. A tolerance
   alone hid the JPEG error.
3. **Random programs.** The runner from this study builds valid programs from the block list and
   checks: any tile size, whole against part, saved against live, more memory never fails, bytes
   read within 3 times the file, results together equal results alone. New blocks join by declaring
   their parameter ranges.
4. **Conversions.** 122 pairwise cases cover every allowed pair of sample type, channels, size,
   layout and output. The full matrix would be 113,400. Each writer's output opens in another
   program.
5. **Labels made by people.** F1 on labelled nuclei, never a count. BBBC039 and BBBC038 (CC0) give
   hundreds of images in place of one.
6. **Three browsers.** The same tables and pixels in Chromium, Firefox and WebKit.

| Tier | Runs | Budget |
| --- | --- | --- |
| Every pull request | 40 checks, 12 files with one random program, 30 conversions, read counts on generated 4,096 px files | At most 15 s added to the fast tier |
| Slow tier, for blocks, convert and codecs | 97 conversions, 60 files with random programs | 90 s |
| Nightly | Full corpus, new seed, large files, whole planes, signed JPEG difference | 25 min |

Counts, such as reads and decodes, are tested in CI. Times are tested at night only. Pull request
checks stay at or below 8 minutes, as today.

**Corpus.** 25 additions are listed with address, size and licence. The first eight are about 700
MB: gain map phone photos, two labelled nuclei sets, an 81 MP 16-bit scan, a large FITS mosaic, a
284 MP panorama, an animated WebP and the JPEG XL conformance files. The licence of the FITS mosaic
is not confirmed yet, so it waits for that. Before adding files, certify the ordinary ones that we
have. No real photo in the corpus is checked by another tool today.

## Agent tests

The question is whether an agent with the package gives more right answers than one without it.

- **Tasks.** 40 private ones in four groups of ten: ordinary conversion, scientific files, several
  steps, and requests that should be refused or questioned. The 20 public tasks become practice. A
  task that plain tools always pass is replaced. Files are compressed, damaged, very large or
  numerous.
- **Arms.** A: common tools. B: A plus the package. C: B with one more change under test. The
  machine has no Firefox to borrow a decoder from, and its installed programs are hidden.
- **Measures.** Correct, wrong but stated as right, honest refusal, cost, turns, time, whether our
  short calls were used, and whether a `CHECK` line changed the program.
- **Size.** 40 tasks, twice each. That detects a rise from 50% to 70% about four times in five. The
  old plan of 20 tasks once detects it one time in four. At pilot prices, three arms cost about $40.
  Harder tasks may cost up to $150.
- **When.** A first baseline in M0, eight tasks after every milestone, the full set in M2 and M7.

**Stop rule.** After M2, the package has to show one of two things on the harder tasks: at least 10
points more right answers, or the same right answers for at least 20% less cost. If it shows
neither, we stop adding blocks and work on discovery and the short calls first.

We publish every run, whatever it shows.

## Performance budgets

"Today" and "prototype" are from this machine, mostly one to three runs. Budgets are for the same
files and machine.

| Work | Today | Prototype | Budget |
| --- | ---: | ---: | ---: |
| 24 MP JPEG: table, outline and `look()` | 38 s | 7.3 s | 9 s, and one decode |
| The same, peak memory | about 340 MiB | about 280 MiB | 300 MiB |
| 24 MP JPEG to 1,024 px WebP | 1.0 to 1.2 s, 93 MiB | 1.1 to 1.2 s, 117 MiB | Pipeline bytes, within 10 MiB of it |
| Screenshot, 2,400 x 1,510 PNG, for a model | not possible | 558 ms (Sharp 80, Jimp 480) | 480 ms |
| Threshold change on an open NDPI region | about 1.5 s | 26 to 91 ms | 100 ms |
| First complete picture of a 6.9 GB slide, in a browser viewer | no viewer | 1.1 s | 1 s |
| Slider on a 12 MP photo | about 40 s, full-size answer | 17 to 40 ms median, 93 ms worst, 480 px preview | 50 ms median, 150 ms worst, preview |
| First download for a result, gzipped, without codecs | 151 KiB | 90 KiB | 100 KiB |

Times for the 24 MP case are for results requested together.

Slow today and part of the plan: PNG, where even Jimp is faster on a screenshot, and median, which
needs about 10 s for 24 MP.

## The plan

Each numbered item is one pull request. Items in one milestone touch different files and can be
built at the same time, unless the text gives an order. I would keep to the way #113 worked: Opus
agents build in separate worktrees, I review and measure again, and you approve each merge and
release.

### M0: right answers first

Release 0.29, with `inspect` and `blocks`.

| # | Pull request | Defects |
| ---: | --- | --- |
| 1 | JPEG rounding, in TypeScript and WASM. On its own, because it changes nearly every color JPEG | 2 |
| 2 | HDR writer | 1 |
| 3 | PNG files with many chunks | 8, 9 |
| 4 | Pictures that come out invisible or upside down, and the main picture of a slide chosen without asking | 3, 4 |
| 5 | Uncompressed FITS, NPY and one-strip TIFF read many rows at once. TIFF rows copied whole | 5, 6, 7 |
| 6 | Lost facts: map position, CZI pixel size, N5 zeros | 10, 11, 12 |
| 7 | Block rules: window sizes, blur reach, `open.region`, missing samples, `area`, `openImage`, other names, one-channel gray JPEG, and the library version in saved programs. Also the faster blur loop, which took the 24 MP case from 38 to 25 s with identical results | 13, 14, 17 |
| 8 | Package: `AGENTS.md`, docs in the tarball, README and `llms.txt` to size, export patterns, one import path, links, `--version`, strict `extract` | 19, 23, 25 |
| 9 | Test tools: the check format, the random program runner, generated large files | |
| 10 | Agent tests: 40 private tasks, a closed box, the first baseline | |

Done when:

- Every defect in the [evidence list](image-programs-evidence.md#defects) marked M0 has a test that
  fails on `ffca0054` and passes now.
- FITS, NPY and one-strip TIFF at 5,000 x 5,000 finish blur, threshold and objects at default limits
  and read at most 3 times the file size.
- The mean signed difference from libjpeg-turbo is within 0.05 on every color JPEG, in both engines.
- Printing `package.json`, a file list and the first 60 README lines in one command, cut to 10,000
  characters, still shows `AGENTS.md`.
- In eight pilot-style runs, at least six open the guide or use the short calls.

### M1: one engine

Release 0.30, together with M2. Item 1 comes first and decides whether the rest goes ahead.

| # | Pull request |
| ---: | --- |
| 1 | The core: images, values, the plan, one memory limit, shared work that can be stopped. It runs region, blur, threshold, objects, outline, table and file. Includes the tile shape for the files of the one-week test |
| 2 | Readers state how they store pixels, and count what they decode. JPEG, PNG, TIFF, COG, NDPI, SVS, SCN, FITS, NPY, NetCDF, HDF5 and LIF first |
| 3 | The four kinds of image, and the present blocks on the engine |
| 4 | The photo pipeline as a source, with `resize` and turned photos |
| 5 | Requests made together share one plan, `look()` uses it, `explain()` prints it |
| 6 | Blocks leave the graph. The random programs run on both engines before this is merged |

**The test after one week.** The same program runs on a JPEG, a turned JPEG, a TIFF in strips, a
TIFF in tiles, an NDPI, a COG, a PNG and a LIF file. The engine stops there, and I come back to you
with the graph as the other choice, if one of these is true:

- With enough memory, a file decodes any stored tile more than 1.2 times.
- The planned and the real number of decoder starts differ.
- The core is over 1,200 lines, or it contains the name of a block or a format.

Done when:

- Results requested together equal the same results requested alone, byte for byte. Each stored tile
  is decoded once when memory allows.
- With enough memory, planned work equals real work for every block and every reader in item 2.
- With limits of 512, 64 and 32 MiB, the output is identical or the job stops before decoding.
- More memory never makes a program fail.
- The 24 MP case takes under 9 s with one decode and stays under 300 MiB. The Landsat outline that
  fails today finishes with default limits.
- `resize({ width: 1000 })` on the 24 MP JPEG stays under 150 MiB.
- float64 samples and large integers keep their digits through `blur`, or the report says that they
  do not.
- The first result downloads at most 100 KiB gzipped without codecs, and the engine at most 18 KiB.
- Tables and pixels are the same in Node.js, Chromium, Firefox and WebKit.

### M2: convert

Items 1 to 3 start beside M1. Release 0.30 with M1.

| # | Pull request |
| ---: | --- |
| 1 | Recipe: types, checks, translation to a program, `suggested`, `explainConvert` |
| 2 | Photo route: `accept`, size limits, `unchanged`, animation kept, `convertMany` |
| 3 | PNG speed |
| 4 | Data route on the engine: `component`, `resize`, output range and palette, level choice |
| 5 | Writers: NPY, TIFF with map position, COG, `patch` on sinks |
| 6 | `changes` and `report`, what each codec holds (EXIF, ICC, XMP), and errors that say when a file is cut off |
| 7 | Functions on the root, `purejsimage/tools`, `dist/cdn/` |
| 8 | Commands: `convert`, `run`, `look`, `blocks` |

Done when:

- All 13 tasks of the approved plan pass in Node.js, Chromium, Firefox and WebKit with the same
  decoded pixels.
- Every corpus file gives a result or a coded error in under 20 s and 512 MiB.
- At least 93% of valid files that hold a picture convert after following `suggested` once.
- No result is fully transparent unless its source is. Maps that GDAL draws north up are north up.
- Photo output equals the hand-written pipeline byte for byte.
- Every recipe and its returned program give the same bytes.
- rasterio reads the same values, position, coordinate system and no-data from TIFF and COG as from
  the source, or `changes` names the difference. An independent COG validator passes.
- `changes` agrees with Sharp and GDAL on every listed field, or says "not checked".
- `maxBytes` is never exceeded. A fitting file without a GPS position comes back unchanged.
- A one-file page for a GSF map with `openImage`, `run` and `convert` from `createTools` is under
  320 KB gzipped. It is 304 KB. The limit was 300 KB until the last blocks came in.
  The owner approved the new limit on 2026-12-22.
  The first limit was 200 KB raw. It came from a page of 98 KB where an agent picked the parts by
  hand. That page had none of these three functions, so `createTools` could not reach the limit. The
  short import gives 1,501 KB gzipped (4,383 KB raw).
- The full agent test has been run and published, and the [stop rule](#agent-tests) applied.

### M3: blocks that give right answers

Release 0.31 with M4. The `image` parameter and `calculate` come first, in one pull request. After
that, each block in [the set](#the-set) marked M3 is its own small pull request. `report`, `CHECK`
lines, the new `look()`, `compare` and `expect` are one more.

Done when:

- Every M3 block matches its reference in [the set](#the-set) on at least five kinds of real image,
  with missing samples and three tile sizes.
- Nuclei: F1 is at least 0.85 with documented settings on `image76`, and within 0.01 of the same
  steps in scikit-image. The median F1 over 50 held-out BBBC039 images is published.
- A tilted height map has no object larger than 1% of the image with a surface subtracted and
  `{ deviations: 3 }`.
- Two Landsat dates subtracted by position equal rasterio. Two images that cannot be matched fail
  and name `match`.
- Six test programs run from JavaScript and JSON with the same results: ratio, change between dates,
  brightness inside objects, mask, maximum over z, and nuclei.
- On 60 new cases, half wrong on purpose, `CHECK` lines flag at least 24 of the 30 wrong ones and at
  most 3 of the 30 right ones.
- A 59 MP mask with 88,000 objects stays under 400 MiB.

### M4: any size, live

| # | Pull request |
| ---: | --- |
| 1 | Levels that are exact halves, with missing samples left out of the average and `subtractBackground` on smaller levels |
| 2 | `view()` on stored levels, with cancelling and the worker |
| 3 | Levels for files without them: scaled decode, region decode, one build pass, the disk option |
| 4 | `cacheBytes`, `trace()` and previews |
| 5 | Examples: canvas, OpenSeadragon, deck.gl, Leaflet |

Done when:

- Tiles of any program equal the same area of the whole result at that level, at two tile sizes,
  with 0 different samples.
- Each stored tile is decoded at most once for one screen. In a 30-frame fling over the NDPI slide,
  at most 10% of the requested tiles are decoded.
- A view that does not fit in memory is refused before decoding.
- Changing step N runs no step before N and decodes nothing. This is counted, not timed.
- The 121 MP JPEG with the disk store stays under 300 MiB.
- After `close()`, no file handle, worker or temporary file remains.
- The same tiles come out in Chromium, Firefox and WebKit.

### M5: one website app

Starts when `view()` and `trace()` are merged. It needs no package release.

| # | Pull request |
| ---: | --- |
| 1 | The page: steps, picture, table, code, phone layout |
| 2 | Inspect and convert as states of the same page |
| 3 | Links, saved pictures that carry their program, docs examples that open in the app |
| 4 | The seven [demonstrations](#the-website), with their files hosted |
| 5 | The resize page moves to the app |

Done when:

- 100 slider moves on the 12 MP photo: median under 50 ms, worst under 150 ms, at least 75 pictures
  shown. Also measured on a real phone.
- A link or JSON export loads back to the same program, for every docs example.
- Every block gets working controls from its description, with no page code that names the block.
- A hostile link runs and fetches nothing. Everything works by keyboard.
- Code before the first picture is under 300 KB gzipped.

### M6: values, stacks and figures

Release 0.32.

| # | Pull request |
| ---: | --- |
| 1 | OME-TIFF writer |
| 2 | OME-Zarr 0.5 writer with levels |
| 3 | `runMany` over many files or one axis, with one table. In the command line it is `run` with several files, a folder or `--each AXIS` |
| 4 | `merge`, `overlay`, `montage`, `text`, `scaleBar`, `rotate`, `flip`, `sharpen`, `matchColor`, one each |
| 5 | Model input: `pixels({ type, layout, scale, mean, std, missing, background })` |
| 6 | A view as an OME-Zarr store |

Done when:

- tifffile, zarr-python and ome-types read OME outputs with equal values, axes and pixel sizes.
- GDAL reads any program through the store with 0 difference at full size.
- All ten test programs run from JavaScript and JSON with the same results.
- A run over 200 files gives one table and continues after a bad file, which is listed.

### M7: proof and promises

Release 0.33.

- The full agent test again, with new inputs, on one strong and one small model.
- Program format `version: 1` is frozen. A field never changes its name, meaning or default within
  it.
- `convert` recipes are already frozen from 0.30. Block names and defaults freeze here.
- Docs, migration guides and pages for the jobs people search for.

Done when the results are published, no open defect gives a wrong answer without an error, and every
promise above has a test that fails when it is broken.

## Risks

| Risk | What limits it |
| --- | --- |
| A reader decodes more than the plan says. There are 188 | The common formats first. Every source counts real decodes and a test compares them. The others are reported as not known |
| The new engine and the graph drift apart | Shared loops and a test that runs both on the same programs, until blocks leave the graph |
| The engine grows into a second graph | The test after one week. If it passes 4,000 lines before it does what blocks do today, we stop and choose again |
| Previews are quoted as results | `exact` and the label come from the API, and no table comes from a view |
| `suggested` picks the wrong plane | It is a separate step that the caller sees, unless `choose` says otherwise |
| Splitting looks right and is not | F1 on labels, outlines by default and careful claims |
| `CHECK` lines cry wolf | Tested on new cases. A line that is wrong more than 1 time in 10 is removed |
| Fixing JPEG pixels surprises users | A changelog entry with the size of the change, and one release that carries it |
| Agents still choose their own code | The stop rule after M2 |

## Left out

- Threads. Kernels scale well, but splitting an image into strips was slower than one thread,
  because strips decode their neighbours again. Loops stay plain functions, so threads can come
  later.
- A process-wide cache or a disk cache.
- AI models. Their masks can enter as images.
- A tile server or a viewer package of ours.
- Polygons as a fourth kind of result. Outlines and boxes cover the present tasks. I would decide
  after M3, when the agent tests show whether people need them.
- DZI and IIIF output or addresses. The prototype worked, and no user has asked.
- FFT as a block, deconvolution, volume rendering.
- openEO or another program format. The three pixel steps of our example take 1,641 bytes there and
  it has no step that finds objects.
- PDF input.

## Other choices on this page

I would go ahead with these unless you object.

1. `convert` is a short form over one program and returns that program.
2. Lengths count full-resolution pixels or carry a unit.
3. `'otsu'`, `'li'` and `{ deviations }` replace the approved `'auto'`.
4. `inspect`, `convert` and `openImage` are on the package root and load on use.
5. `openImage` replaces `open`, and works without `await`.
6. TIFF and COG are in the first `convert` release, and OME formats follow in M6.
7. The website tools become one app, and the resize page goes last.
8. `convert` recipes are stable from 0.30. Block programs are stable from M7, and each saved one
   records the version that wrote it.
9. Six JPEG XL test files, 77 s of CPU time, move to the slow tier, if a review shows that nothing
   is lost for pull requests.

## Changes to approved plans

| Approved on 21 December | Proposed |
| --- | --- |
| Blocks run on the analysis graph ([blocks](blocks.md), decision 1) | Blocks run on a small engine of their own, if it passes its first week |
| `threshold({ below: 'auto' })` | Named rules |
| Three kinds of value, one kind of image | Four kinds of image. Table and file stay |
| Stage 3 builds an MCP package | Docs, command line and playground first |
| The root package never imports `convert` ([convert](convert.md)) | The root has small functions that load it on use |
| Recipe field `as`, five routing rules | Two rules, no field |
| TIFF output in the second version of `convert` | In the first, because one writer covers TIFF, GeoTIFF and COG |
| `ANIMATION_DROPPED` and other change codes, and `next` in errors | The table on this page, and `suggested` |
| `convert` never guesses between datasets | It picks the main picture of a slide, and reports that |
| No several outputs per call and no streams in the first version | `convertMany` and `sink`, because both exist underneath |
| Colors first, then resize | Resize measured values first, then colors |
| JPEG XL output in the second version | Not in this cycle. No agent task or download figure asked for it |
| `open`, and `run --table --picture` | `openImage`, and `run --out NAME=FILE` |
| Twenty agent tasks | Forty private ones, twice each |

This page is the plan of record. `convert.md` and `blocks.md` are updated to match it as each part
lands.

## Progress

A box is ticked when the "Done when" checks of that milestone pass on the branch.

- [ ] M0: right answers first. All defects are fixed. Defect 7 is a loss of speed, so its test cannot
  fail on the old code. The last check is not met: 17 of 25 agents, not six of eight, used the
  package when nothing told them to. All 12 did with one line in the notes of their project.
- [ ] M1: one engine. The first table of a photo from `purejsimage/blocks` downloads less than
  100 KiB without codecs, and a browser test holds that limit. The first pixels of a GSF height map
  need 103,503 bytes without codecs and format readers, 1% over the limit of 102,400. The short
  import from `purejsimage` needs 121,012. All other checks pass.
- [x] M2: convert. All 451 corpus files that hold a picture convert, in at most 13.5 s and 278 MiB.
  See the [last run](image-programs-evidence.md#independent-audits). The
  [agent test](image-programs-evidence.md#agent-test-with-40-tasks) meets the stop rule: 97% right
  answers with 0.28.0 against 80% with common tools. This branch ran 25 of the 40 tasks, once, and
  got 22 right.
- [x] M3: blocks that give right answers
- [ ] M4: any size, live. The [fling check](#counting-work-during-a-fling) still exceeds 10%. All other checks pass.
- [ ] M5: one website app. [Desktop checks passed](image-programs-evidence.md#website-checks). No real phone was measured.
- [x] M6: values, stacks and figures. tifffile, zarr-python and ome-types read the OME files of CZI,
  ND2, LSM and OME-TIFF stacks with equal values, and GDAL reads programs through the store.
  OME-TIFF has no smaller levels. `runMany` over 212 files gave one table with the same
  18,819 areas as SciPy and listed the 2 bad files, and 51 model inputs equal NumPy exactly.
- [ ] M7: proof and promises
