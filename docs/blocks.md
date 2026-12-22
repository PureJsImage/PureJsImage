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
console.log(table.rowCount) // 8
console.log(table.row(0)) // { label: 1, x: 580, y: 134, width: 23, height: 24, ... }
console.log(table.report)
await writeFile('spots.jpg', picture.bytes)
await writeFile('steps.png', steps.bytes)
```

The sample is the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg).
`steps.png` shows every step side by side. A wrong threshold is easy to see there and hard to see
in a count. In a browser, `openImage` takes a `File`, `Blob`, `Uint8Array` or `URL` instead of a
path.

## Read the file once

Ask for results together, as above, and the file is read once for all of them. Requests made in the
same turn of the event loop share their steps and their reads. One `await` after another opens and
reads the file again each time. When such a second read takes over a second, the report says so.

A chain never changes. Each step returns a new chain and reads no pixels, so `image` above can start
several chains.

`openImage` returns at once. An unknown option, block or parameter throws right there. A missing
file or a wrong selection is reported by the first result. To find that out earlier, write
`await openImage(file)`. It opens the file and gives a chain with the same methods.

If one of several results needs more memory than allowed, only that one fails. `close()` stops all
work that is still running for the image.

## Choose what to open

`openImage` takes the same fields as `preview`: `reader`, `dataset`, `axes`, `at`, `channel`,
`frame`, `level` and `region`. Choose the plane once. The steps that follow work on that plane. With
an explicit `level`, the `region` in `openImage` counts pixels of that level, as it does in
`preview`. The `region` step always counts full-resolution pixels.

```js continued
const band = openImage('raman.wdf', { at: { shift: 2 } })
console.log((await band.statistics().table()).row(0).mean) // 23.5
```

`kind` says what the samples are when the file does not: `color`, `values`, `mask` or `labels`.
Use `labels` for a file whose numbers are object numbers or classes. Its objects can be measured
without a threshold.

When a file holds several images and none is chosen, the first result fails. The error lists them in
`choices`, and `suggested` holds a program with one of them that would run.

## Blocks

| Job | Blocks |
| --- | --- |
| Choose a part | `region`, `component`, `resize`, `project` |
| Clean | `gray`, `blur`, `median`, `subtractBackground` |
| Combine two images | `calculate`, `match`, `mask` |
| Find objects | `threshold`, `morphology`, `fillHoles`, `split` |
| Measure | `objects`, `keep`, `statistics` |
| Draw | `outline` |
| Check | `compare`, `expect` |

The [block reference](block-reference.md) describes each one and shows how to write your own.
`describeBlocks()` from `purejsimage/blocks` returns the same facts as JSON, with a JSON Schema and
an example for each block. It also lists names from other tools in `otherNames`, such as `crop` for
`region`. A call to such a name fails with the right one.

Blocks that work on one value per pixel use the gray of a color image, unless `component` picks one.
The report says so. In the galaxy photo above, gray gives 8 spots and
[blue gives 20](block-reference.md#colors-and-other-values-per-pixel).

## Results

| Call | What you get |
| --- | --- |
| `table()` | The rows of the last step that measures, such as `objects`, with units for each column. |
| `file({ format, quality, maxBytes })` | A picture. PNG unless `format` or `accept` says otherwise. `maxBytes` lowers the JPEG or WebP quality until the file fits, and fails when it cannot. With `sink`, the file goes there and the result has no `bytes`. |
| `pixels()` | The exact samples in one typed array. |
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

```text
Input 696 x 472 color image. Read at full size.
1 blur sigma 1
2 threshold above 200: 0.5% marked
3 objects: 8 found. Median 7 px. The largest holds 75.1% of the marked area.
CHECK 62.5% of the objects are under 10 px. This is usually noise. Blur first, or use keep.
CHECK One object holds 75.1% of the marked area. It may be background or several touching objects.
CHECK Step 1 (blur) read the colors as gray. Set "component" to use red (0), green (1) or blue (2).
```

`CHECK` names something that is often a mistake. The large object here is the bright core of the
galaxy, so it is right.

`look()` numbers up to 60 objects with their `label` in the table. No side is longer than 1,568
pixels, so a model can read the picture without making it smaller. For a closer view, show one step,
one place or both:

```js continued
const { x, y } = table.row(0)
const close = await spots
  .outline()
  .look({ step: 4, region: { x: x - 20, y: y - 20, width: 64, height: 64 } })
await writeFile('close.png', close.bytes)
```

## Positions and units

`x`, `y`, `width` and `height` in a table are whole pixels of the source image at full resolution.
`area` counts full-resolution pixels too. That stays true after a crop and on a smaller `level`, so
pass a row to `region` to look at one object.

```js continued
const closeUp = await image.region(table.row(0)).file()
```

Areas and positions also come in the unit of the file when both axes have the same one, such as
`physicalArea` in m². On a smaller `level`, `sigma` and the outline width count pixels of that level.

## Save a chain and run it again

```js continued
import { run } from 'purejsimage'

const text = JSON.stringify(spots)
console.log((await run('galaxy.jpg', JSON.parse(text)).table()).rowCount) // 8
```

The program holds the choices from `openImage`, the steps and the library version:

```json
{
  "version": 1,
  "library": "0.28.0",
  "steps": [{ "blur": { "sigma": 1 } }, { "threshold": { "above": 200 } }, { "objects": {} }]
}
```

A program can also have `outputs`, in the form that `results()` takes. `run(file, program).results()`
writes them.

`run` checks every block, parameter and name before it opens the file. File names, companions and
limits are not saved. Pass them to `run`.

Name a step with `.as('smooth')` to use its image later. The program stores the name in the step,
and `outline({ on: 'smooth' })` draws on that image.

## Use a second image

`calculate`, `match`, `mask`, `compare` and `objects({ measure })` take another chain, also from
another file. This measures what JPEG compression changed:

```js
import { convert, openImage } from 'purejsimage'

const { bytes } = await convert('galaxy.jpg', { format: 'jpeg', quality: 30 })
const before = openImage('galaxy.jpg').gray()
const formula = 'abs(image - before)'
const change = openImage(bytes).gray().calculate({ formula, with: { before } })
console.log((await change.statistics().table()).row(0).mean.toFixed(2)) // 3.19
```

Map coordinates or a pixel size in the files decide which pixels belong together. When only one image
has them, both must have the same width and height, and the report says that they were joined by
pixel position. `match` puts an image on the grid of another one.

A saved program holds the steps of the second image and a name for its file, here `before`. Pass
the file under that name with `run(file, program, { inputs: { before: 'galaxy.jpg' } })`.

## Errors

A failed step names itself, gives the reason and suggests a fix.

```text
Step 2 (threshold) failed. Unknown parameter "value". Valid parameters: above, below, component.
```

The error is a `StepError` with `step` and `block`. Step 0 is the file.

## Memory

`limits.maxWorkingBytes` defaults to 512 MiB and can go up to 1 GiB. It covers the tiles, the
decoded rows, the tables of a step and the output. The memory of the whole job is planned before any
pixels are read. A result that does not fit is refused, and the message says what it needs:

```text
This job does not fit into 1 MiB of working memory. The tiles of one step do not fit. Choose a smaller part of the image or allow about 4 MiB with maxWorkingBytes in "limits".
```

More memory never makes a job fail. It lets several results share a read. `explain()` shows the
plan.

- A photo is decoded once from top to bottom for each pass. Only a band of rows is kept. A photo
  that is stored sideways or upside down needs more rows, up to the whole picture.
- A tiled or uncompressed scientific file reads the parts it needs. A file that stores its image as
  one compressed part is decoded whole.
- `pixels()`, and `file()` with `maxBytes`, hold the complete result.
- The process uses more than this limit, for decoders, the encoder and JavaScript itself.
