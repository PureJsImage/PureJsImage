# Find, measure and draw objects in any image

`openImage` opens every file that [`inspect`](inspect.md) opens. Steps such as `blur`, `threshold`
and `objects` follow. The result is a table, a file, the pixels or a picture of every step. The
chain saves as JSON. It needs a version after 0.28.0.

```js
import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const image = openImage('galaxy.jpg')
const spots = image.blur({ sigma: 1 }).threshold({ above: 200 }).objects()

const [table, picture, steps] = await Promise.all([
  spots.table(),
  spots.outline().file({ format: 'jpeg', quality: 85 }),
  spots.outline().look(),
])
console.log(table.rowCount) // 7
console.log(table.row(0)) // { label: 1, x: 580, y: 134, width: 28, height: 25, ... }
console.log(table.report)
await writeFile('spots.jpg', picture.bytes)
await writeFile('steps.png', steps.bytes)
```

The sample is the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg).
`steps.png` shows every step, so a wrong threshold is easy to see. In a browser, `openImage` takes
a `File`, `Blob`, `Uint8Array` or `URL`.

## Read the file once

Ask for results together, as above, and the file is read once for all of them. One `await` after
another reads the file again each time. The report says so when that takes over a second.

A chain never changes, so `image` above can start several chains.

An unknown option, block or parameter throws at once. A missing file or a wrong selection is reported
by the first result. To find that out earlier, write `await openImage(file)`. It opens the file and
gives a chain.

If one result needs more memory than allowed, the others still arrive. `close()` stops all work
that still runs for the image.

## Choose what to open

`openImage` takes the same fields as `preview`: `reader`, `dataset`, `axes`, `at`, `channel`,
`frame`, `level` and `region`. All steps work on the plane chosen here. With an explicit `level`,
the `region` in `openImage` counts pixels of that level, as it does in `preview`. The `region` step
always counts full-resolution pixels.

```js continued
const band = openImage('raman.wdf', { at: { shift: 2 } })
console.log((await band.statistics().table()).row(0).mean) // 23.5
```

`kind` says what the samples are when the file does not: `color`, `values`, `mask` or `labels`.
Use `labels` for a file whose numbers are object numbers or classes. Its objects can be measured
without a threshold.

When a file holds several images and none is chosen, the result fails. The error lists them in
`choices`, and `suggested` holds a program with one of them that would run.

## Blocks

| Job | Blocks |
| --- | --- |
| Choose a part | `region`, `component`, `resize`, `flip`, `project` |
| Clean | `gray`, `blur`, `median`, `subtractBackground` |
| Combine two images | `calculate`, `match`, `mask` |
| Find objects | `threshold`, `morphology`, `fillHoles`, `split` |
| Measure | `objects`, `keep`, `statistics` |
| Draw | `outline` |
| Check | `compare`, `expect` |

The [block reference](block-reference.md) describes each one and shows how to write your own.
`describeBlocks()` from `purejsimage/blocks` returns the same facts as JSON, with a JSON Schema and
an example for each block. A name from another tool, such as `crop`, fails with the right one.

Blocks that work on one value per pixel use the gray of a color image, unless `component` picks one.
The report says so. In the galaxy photo, gray gives 7 spots and
[blue gives 20](block-reference.md#colors-and-other-values-per-pixel).

## Results

| Call | What you get |
| --- | --- |
| `table()` | The rows of the last step that measures, such as `objects`, with units for each column. |
| `file({ format, quality, maxBytes })` | A picture. PNG unless `format` or `accept` says otherwise. `maxBytes` lowers the JPEG or WebP quality until the file fits, and fails when it cannot. With `sink`, the file goes there and the result has no `bytes`. |
| `pixels()` | The exact samples in one typed array, or [numbers for a model](block-reference.md#numbers-for-a-model). |
| `look()` | One PNG with a small labelled picture of every step. |
| `results({ name: { from, format } })` | Several files from one read, by name. Tables are written as `csv` or `json`. |
| `explain()` | What will be read, how often and with how much memory. Reads the headers only. |

Each result has these fields:

- `report` is plain text that says what each step found.
- `program` is the program with every automatic number filled in. It gives the same result again.
- `exact` is `false` when a smaller copy of the image was measured. Counts and areas are estimates
  then.
- `changes` lists what the output no longer holds, such as units or alpha.

Each call takes a `signal` that stops this result. The others go on.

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
gray. Measured samples have no fixed black and white, so percentiles 1 and 99 set the range, unless
you pass `range: [black, white]`.

## Check a result

Read the report before you trust a count:

```text printed
Input 696 x 472 color image. Read at full size.
1 blur sigma 1
2 threshold above 200: 0.5% marked
3 objects: 7 found. Median 5 px. The largest holds 74.6% of the marked area.
CHECK 57.1% of the objects are under 10 px. This is usually noise. Blur first, or use keep.
CHECK One object holds 74.6% of the marked area. It may be background or several touching objects.
CHECK Step 1 (blur) read the colors as gray. Set "component" to use red (0), green (1) or blue (2).
```

`CHECK` names something that is often a mistake. Here the large object is the core of the galaxy,
so it is right.

`look()` numbers up to 60 objects with their `label` in the table. No side is longer than 1,568
pixels, which models read without shrinking. For a closer view, show one step, one place or both:

```js continued
const { x, y } = table.row(0)
const close = await spots
  .outline()
  .look({ step: 4, region: { x: x - 20, y: y - 20, width: 64, height: 64 } })
await writeFile('close.png', close.bytes)
```

## Positions and units

`x`, `y`, `width`, `height` and `area` in a table count pixels of the source image at full
resolution, also after a crop and on a smaller `level`. So `image.region(table.row(0))` shows the first object.

Areas and positions also come in the unit of the file when both axes have the same one, such as
`physicalArea` in m². On a smaller `level`, `sigma` and the outline width count pixels of that level.

## Save a chain and run it again

```js continued
import { run } from 'purejsimage'

const text = JSON.stringify(spots)
await writeFile('spots.json', text)
console.log((await run('galaxy.jpg', JSON.parse(text)).table()).rowCount) // 7
```

The program holds the choices from `openImage`, the steps and the library version:

```json
{
  "version": 1,
  "library": "0.28.0",
  "steps": [{ "blur": { "sigma": 1 } }, { "threshold": { "above": 200 } }, { "objects": {} }]
}
```

A program can also have `outputs`, as `results()` takes them. `run(file, program).results()` makes
them.

`run` checks the whole program before it opens the file. File names, companions and limits are not
saved. Pass them to `run`.

Name a step with `.as('smooth')` to use its image later. `outline({ on: 'smooth' })` draws on it.

The saved file also runs from a shell. `look` draws every step:

```sh
npx purejsimage run spots.json galaxy.jpg --out table=again.csv
npx purejsimage look spots.json galaxy.jpg check.png
```

## Measure many files

`runMany` takes a folder, a list of files or the `File` objects of a page. It gives one table, with
the file in the first column.

```js continued
import { runMany } from 'purejsimage'

const all = await runMany('scans', spots)
console.log(all.rowCount, all.failed.length) // 7 0
await writeFile('all.csv', all.toCSV())
```

A bad file does not stop the run. `failed` has its name, `code` and `message`.
[One axis](block-reference.md#many-files-or-one-axis) of a stack works too. In a shell, give `run`
a folder.

## Use a second image

`calculate`, `match`, `mask`, `compare` and `objects({ measure })` take another chain, also from
another file. This measures what JPEG compression changed:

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

A saved program names the second file, here `before`. Pass it again with
`run(file, program, { inputs: { before: 'galaxy.jpg' } })`.

## Errors

A failed step names itself, the reason and a fix.

```text
Step 2 (threshold) failed. Unknown parameter "value". Valid parameters: above, below, component.
```

The error is a `StepError` with `step` and `block`. Step 0 is the file.

## Memory

`limits.maxWorkingBytes` defaults to 512 MiB and can go up to 1 GiB. It covers the tiles, the
decoded rows, the tables of a step and the output. A result that does not fit is refused before any
pixels are read, and the message says how much it needs. `explain()` shows the plan.

- A photo is decoded once from top to bottom for each pass. Only a band of rows is kept. A photo
  that is stored sideways or upside down needs more rows, up to the whole picture.
- A tiled or uncompressed scientific file reads the parts it needs. A file that stores its image as
  one compressed part is decoded whole.
- `pixels()` and `file({ maxBytes })` hold the complete result.
- The process uses more than this limit, for decoders, the encoder and JavaScript.
