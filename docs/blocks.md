# Find, measure and draw objects in any image

Chain steps with `openImage` to get a table, pixels or a file. This example needs version
0.29.0 or newer. Cleaning scanned pages, alignment and `findCopies` need version 0.30.0 or newer.

```js
import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const image = openImage('galaxy.jpg')
const bright = image.blur({ sigma: 1 }).threshold({ above: 200 }).objects()
const spots = bright.keep({ area: { min: 20 } })

const [table, picture, steps] = await Promise.all([
  spots.table(),
  spots.outline().file({ format: 'jpeg', quality: 85 }),
  spots.outline().look(),
])
console.log(table.rowCount) // 2
console.log(table.row(0)) // { label: 1, x: 580, y: 134, width: 28, height: 25, ... }
console.log(table.report)
await writeFile('spots.jpg', picture.bytes)
await writeFile('steps.png', steps.bytes)
```

Download the [galaxy photo](https://purejsimage.com/assets/readme/hubble-galaxy.jpg).
The two objects are the cores of its two galaxies. `steps.png` has a picture of every step, where a
wrong threshold is easy to see. In a browser, pass a `File`, `Blob`, `Uint8Array` or `URL`.

## Read the file once

Ask for results together to share reads. Separate awaits read the file again.
A chain never changes, so you can reuse `image`.

An unknown option, block or parameter throws at once. A missing file or a wrong selection is reported
by the first result. To find that out earlier, write `await openImage(file)`. It opens the file and
gives a chain.

If one result needs more memory than allowed, the others still arrive. `close()` stops all work
that still runs for the image.

## Choose what to open

`openImage` takes the same fields as `preview`: `reader`, `dataset`, `axes`, `at`, `channel`,
`frame`, `level` and `region`. In `openImage` and the `region` step, use full-resolution pixels
at every level. At half size, a 120 x 90 region starting at (100, 80) gives 60 x 45 samples
starting at (50, 40). [`preview`](inspect.md#preview) uses the selected level's pixels.

```js continued
const band = openImage('raman.wdf', { at: { shift: 2 } })
console.log((await band.statistics().table()).row(0).mean) // 23.5
```

`kind` says what the samples are when the file does not: `color`, `values`, `mask` or `labels`.
Use `labels` for a file of object numbers or classes. Its objects need no threshold.

Some files store numbers with a scale, an offset and a unit. Steps use the values, so
`threshold({ above: 240 })` can mean 240 K. `stored: true` keeps the numbers. Samples that the file
marks as missing or invalid are left out. Steps read packed values in float64. When the scale and
offset allow it, `pixels()` and sample files store them in float32.

For a mean of floating point samples, `statistics` keeps the parts of the sum and rounds after
division. `resize`, `project` and `objects` keep one float64 correction per sum to bound memory.
When large positive and negative values cancel, a small term can still be lost. For example,
the mean of `[2**120, 2**60, 1, -(2**60), -(2**120)]` can come out as 0 instead of 0.2.

If a file needs a selection, the error lists `choices` and gives a program in `suggested`.
Check the report for default selections.

## Blocks

| Job | Blocks |
| --- | --- |
| Choose a part | `region`, `component`, `resize`, `flip`, `rotate`, `project` |
| Clean | `gray`, `blur`, `median`, `sharpen`, `subtractBackground` |
| Clean [scanned pages](https://github.com/PureJsImage/PureJsImage/blob/main/docs/pages.md) | `straighten`, `rectify`, `evenLight`, `removeBorders`, `despeckle`, `pageFacts` |
| Combine two images | `calculate`, `match`, `matchColor`, `mask` |
| Find objects | `threshold`, `morphology`, `fillHoles`, `split` |
| Measure | `objects`, `keep`, `statistics` |
| [Draw](block-reference.md#figures) | `outline`, `merge`, `overlay`, `montage`, `text`, `scaleBar` |
| Check | `compare`, `expect` |

See the [reference](block-reference.md#blocks) or [write a block](block-reference.md#write-your-own-block).
`describeBlocks()` from `purejsimage/blocks` gives JSON Schema and examples.

Blocks that work on one value per pixel use the gray of a color image, unless `component` picks one.
The report says so. Without `keep`, gray gives 7 spots in the galaxy photo and
[blue gives 20](block-reference.md#colors-and-other-values-per-pixel).

## Results

| Call | What you get |
| --- | --- |
| `table()` | Measurements with units. `rows()`, `column(name)` for its values, `columns` with the units, `toCSV()` and `toJSON()`. |
| `file({ format, quality, maxBytes })` | A picture. PNG unless `format` or `accept` says otherwise. `maxBytes` lowers the JPEG or WebP quality until the file fits, or fails. With `sink`, the file goes there and the result has no `bytes`. |
| `pixels()` | The exact samples in one typed array, or [numbers for a model](block-reference.md#numbers-for-a-model). |
| `look()` | One PNG with a small picture of every step, or of each change with `sheet: true`. |
| `results({ name: { from, format } })` | Several files from one read, by name. Tables are written as `csv` or `json`. |
| `explain()` | What will be read, how often and with how much memory. Reads the headers only. |

Each result has these fields:

- `report` is plain text that says what each step found.
- `program` is the program with every automatic number filled in. It gives the same result again.
- `exact` is `false` when a smaller copy was measured, so counts and areas are estimates.
- `changes` lists what the output no longer holds, such as units or alpha.

Each call takes a `signal` that stops this result only.

```js continued
const { objects, outlined } = await spots
  .as('spots')
  .outline()
  .results({
    objects: { from: 'spots', format: 'csv' },
    outlined: { format: 'webp', maxBytes: 100_000 },
  })
await writeFile('spots.csv', objects.bytes)
await writeFile('spots.webp', outlined.bytes)
```

Colors keep their channels in `file()` and `look()`. Any other image shows its first component in
gray. Percentiles 1 and 99 of measured samples become black and white, or with version 0.31.0 or
newer a DICOM window. `range: [black, white]` sets them.

## Check a result

Read the report before you trust a count:

```js continued
console.log((await bright.table()).report)
```

```text printed
Input 696 x 472 color image. Read at full size.
1 blur sigma 1
2 threshold above 200: 0.5% marked
3 objects: 7 found. Median 5 px. The largest holds 74.6% of the marked area.
Step 1 (blur) read the colors as gray. Set "component" to use red (0), green (1) or blue (2).
CHECK 57.1% of the objects are under 10 px. This is usually noise. Blur first, or use keep.
CHECK One object holds 74.6% of the marked area. It may be background or several touching objects.
```

[`CHECK`](block-reference.md#check-lines) names a likely mistake. `keep` removes the noise. The
large object is right: it is the core of a galaxy.

`look()` numbers up to 60 objects with their `label` in the table. No side is longer than 1,568
pixels, which models read without shrinking. For a closer view, show one step, one place or both:

```js continued
const { x, y } = table.row(0)
const close = await spots
  .outline()
  .look({ step: 5, region: { x: x - 20, y: y - 20, width: 64, height: 64 } })
await writeFile('close.png', close.bytes)
```

## Positions and units

`x`, `y`, `width`, `height` and `area` in a table count pixels of the source image at full
resolution, also after a crop and on a smaller `level`. So `image.region(table.row(0))` is the first
object.

With matching axis units you also get `physicalArea`, such as m².
At every stored level, `sigma`, filter sizes and outline width use full-resolution pixels.
After a `resize` step, filters use resized pixels.

## Save a chain and run it again

```js continued
import { run } from 'purejsimage'

const text = JSON.stringify(spots)
await writeFile('spots.json', text)
console.log((await run('galaxy.jpg', JSON.parse(text)).table()).rowCount) // 2
```

Later versions run it too, with the same defaults. It holds the choices from `openImage`, the steps
and the library version:

```json
{
  "version": 1,
  "library": "0.28.0",
  "steps": [
    { "blur": { "sigma": 1 } },
    { "threshold": { "above": 200 } },
    { "objects": {} },
    { "keep": { "area": { "min": 20 } } }
  ]
}
```

`outputs` in a program are what `results()` takes. `run(file, program).results()` makes them.

`run` checks the whole program first. Pass file names, companions and limits to `run`. They are not
saved.

Name a step with `.as('smooth')` to use its image later. `outline({ on: 'smooth' })` draws on it.

The saved file also runs from a shell:

```sh
npx purejsimage run spots.json galaxy.jpg --out table=again.csv
npx purejsimage look spots.json galaxy.jpg check.png
```

## Measure many files

`runMany` takes a folder, files, pictures from `findCopies` or a page's `File` objects.
It gives one table. The first column is the file.

```js continued
import { runMany } from 'purejsimage'

const all = await runMany('scans', spots)
console.log(all.rowCount, all.failed.length) // 2 0
await writeFile('all.csv', all.toCSV())
```

A bad file does not stop the run. `failed` has its name, `code` and `message`. It also runs along
[one axis](block-reference.md#many-files-or-one-axis) of a stack. In a shell, give `run` a folder.

## Use a second image

`calculate`, `match`, `matchColor`, `mask`, `compare` and `objects({ measure })` take another chain, also from
another file. This measures what JPEG changed:

```js
import { convert, openImage } from 'purejsimage'

const { bytes } = await convert('galaxy.jpg', { format: 'jpeg', quality: 30 })
const before = openImage('galaxy.jpg').gray()
const formula = 'abs(image - before)'
const change = openImage(bytes).gray().calculate({ formula, with: { before } })
console.log((await change.statistics().table()).row(0).mean.toFixed(2)) // 3.16
```

Map coordinates or a pixel size decide which pixels belong together. When one image has neither, the
sizes must be equal, and the report says so.

The file name is the parameter (`with`, `measure`) or formula name (`before`). Pass it to
`run(file, program, { inputs: { before: 'galaxy.jpg' } })`.

## Errors

A failed step names itself, the reason and a fix.

```text
Step 2 (threshold) failed. Unknown parameter "value". Valid parameters: above, below, component.
```

The error is a `StepError` with `step` and `block`. Step 0 is the file.

## Memory

`limits.maxWorkingBytes` defaults to 512 MiB (maximum 1 GiB). Oversized results fail before
decoding. The error gives the size needed. `explain()` shows the plan.
[What uses memory](block-reference.md#what-uses-memory) has the details.
