# Find, measure and draw objects in any image

## Quick Answer

Import `open` from `purejsimage/blocks/node` for a path or from
`purejsimage/blocks` in a browser. It opens every file that
[`inspect`](image-inspector.md) opens. Add steps such as `blur`, `threshold`
and `objects`, then ask for a table, a file, the pixels or a picture of every
step. The chain saves as JSON.

**Unreleased.** The `purejsimage/blocks` entry points need a
[local build](image-inspector.md#install-the-local-build).

## Count bright spots in a photo

Download the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg)
as `galaxy.jpg`. Save this as `spots.mjs` and run `node spots.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { open } from 'purejsimage/blocks/node'

const image = await open('galaxy.jpg')
const spots = image.blur({ sigma: 1 }).threshold({ above: 200 }).objects()

const table = await spots.table()
console.log(table.rowCount) // 8
console.log(table.row(0)) // { label: 1, x: 580, y: 134, width: 23, height: 24, ... }

const picture = await spots.outline().file({ format: 'jpeg', quality: 85 })
await writeFile('spots.jpg', picture.bytes)

const steps = await spots.outline().look()
await writeFile('steps.png', steps.bytes)
```

`steps.png` shows every step side by side. Look at it before you trust a count.

A chain never changes. Each call returns a new chain and reads no pixels, so
`image` above can start several chains. Changing an options object or the result
of `toJSON()` later does not change the chain. The file is opened again for each
result and closed before the result is returned.

## Choose what to open

`open` takes the same fields as `preview`: `reader`, `dataset`, `axes`, `at`,
`channel`, `frame`, `level` and `region`. Choose the plane once. The steps that
follow work on that plane. With an explicit `level`, the `region` in `open`
counts pixels of that level, as it does in `preview`. The `region` step always
counts full-resolution pixels.

```js
const cells = await open('stack.lif', { dataset: 0, at: { z: 3 }, channel: 1 })
```

Some maps store their southern row first. `file()` and `look()` draw them with
north at the top. `region`, object positions and `pixels()` still count rows in
the order of the file, so row 0 is at the bottom of the picture. The caption in
`look()` says so.

## Blocks

<!-- Checked against describeBlocks() by tests/blocks.test.ts. -->

| Block | What it does | Parameters |
| --- | --- | --- |
| `region` | Keep a rectangle. Positions count from the top left of the source image at full resolution, also after an earlier region. | `x`, `y`, `width`, `height` |
| `gray` | Turn colors into one gray component with Rec. 709 weights, as grayscale() does. Alpha is left out. A gray image stays as it is. |  |
| `blur` | Smooth one component with a Gaussian. The result has that one component. Pixels near missing samples become missing. | `sigma`, `component` |
| `threshold` | Mark pixels strictly above or strictly below a value. The result is 1 where the test passes and 0 elsewhere, including missing samples. | `above`, `below`, `component` |
| `objects` | Find groups of touching nonzero pixels and measure each one. Use threshold first. The table has one row per object. | `connectivity` = 8, `component` |
| `statistics` | Measure one component: sample counts, minimum, maximum, mean and population standard deviation. The table has one row. | `component` |
| `outline` | Draw the edges of the found objects in green on the source picture or on a named earlier image. Use it after objects. | `on` = source, `width` = 1 |

An area without valid samples gives a `statistics` row with `finiteCount` 0 and
`NaN` for the minimum, maximum, mean and deviation. The mean or deviation is
also `NaN` when the samples are too large to add up. JSON has no `NaN`, so
`JSON.stringify(table)` writes `null`.

`threshold` needs exactly one of `above` or `below`.

`describeBlocks()` returns the same facts as JSON, with a JSON Schema and an
example for each block. Pass it to a coding agent or build tool definitions
from it.

## Colors and other values per pixel

`component` is optional and selects one value of each pixel.

| Image | Without `component` |
| --- | --- |
| Gray, or one measured value | That value is used. |
| Red, green and blue | Gray is used, with the Rec. 709 weights of `grayscale()`. Alpha is left out. |
| Several other values, such as elevation and uncertainty | The step fails and lists the values to choose from. |

The choice changes the result. In the galaxy photo above, gray gives 8 spots,
red (0) gives 4, green (1) gives 8 and blue (2) gives 20. `look()` writes the
choice next to the step. Set `component`, or add `gray()` first, to make it
visible in the saved program too.

## Results

| Call | What you get |
| --- | --- |
| `table()` | The rows of `objects` or `statistics`, with units for each column. |
| `file({ format, quality, maxBytes })` | A PNG, JPEG or WebP. `maxBytes` lowers the JPEG or WebP quality until the file fits, and fails when it cannot. |
| `pixels()` | The exact samples in one typed array. |
| `look({ panelSize })` | One PNG with a small labelled picture of every step. |

Colors keep their channels in `file()` and `look()`. Any other image shows its
first component in gray. Measured samples have no fixed black and white, so
percentiles 1 and 99 of a spread of samples set the range. Use `pixels()` for
exact values.

## Positions and units

`x`, `y`, `width` and `height` in a table are whole pixels of the source image
at full resolution. That stays true after a crop and on a smaller `level`, so
pass a row to `region` to look at one object.

```js
const row = table.row(0)
const closeUp = await image.region(row).file()
```

Areas and positions also come in the unit of the file when both axes have the
same one. A HeLa height map in metres has `physicalArea` in m².
On a smaller `level`, `sigma` and the outline width count pixels of that level.

## Save a chain and run it again

```js
import { run } from 'purejsimage/blocks/node'

const text = JSON.stringify(spots)
const again = await run('galaxy.jpg', JSON.parse(text))
console.log((await again.table()).rowCount) // 8
```

The program holds the plane from `open` and the steps.

```json
{
  "version": 1,
  "open": {},
  "steps": [{ "blur": { "sigma": 1 } }, { "threshold": { "above": 200 } }, { "objects": {} }]
}
```

`run` checks every block, parameter and name before it opens the file. File
names, companions and limits are not saved. Pass them to `run`.

Name a step with `.as('smooth')` to use its image later. The program stores
the name in the step, and `outline({ on: 'smooth' })` draws on that image.

## Write your own block

Write one loop over a typed array. It runs on each component of each tile.

```js
import { defineBlock, open } from 'purejsimage/blocks/node'

const localContrast = defineBlock({
  name: 'my.local-contrast',
  purpose: 'Subtract the mean of the square around each pixel.',
  neighbours: 8,
  parameters: { radius: { type: 'integer', minimum: 1, maximum: 8, default: 4 } },
  run(input, output, { radius }, { width, height, start, stride }) {
    const count = (2 * radius + 1) ** 2
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const at = start + y * stride + x
        let sum = 0
        for (let dy = -radius; dy <= radius; dy++)
          for (let dx = -radius; dx <= radius; dx++) sum += input[at + dy * stride + dx]
        output[y * width + x] = input[at] - sum / count
      }
  },
})

const image = await open('galaxy.jpg')
const chain = image.use(localContrast, { radius: 6 }).threshold({ above: 20 }).objects()
```

- `neighbours` is how far the loop reads from each pixel, from 0 to 192.
  Outside the image the edge pixel repeats. Missing samples are `NaN`.
- The first tile runs twice with different values beyond `neighbours`. A loop
  that reads too far fails with a message. Later tiles read `NaN` there.
- Alpha is copied. The output has 64-bit floating point samples.
- A saved program stores the block by name. Supply the block again with
  `run(file, program, { blocks: [localContrast] })`.
- The loop is code that you trust. A saved program from someone else can only
  name blocks. It cannot carry code.

## Errors

A failed step names itself, gives the reason and suggests a fix.

```text
Step 2 (threshold) failed. Unknown parameter "value". Valid parameters: above, below, component.
```

The error is a `StepError` with `step` and `block`. Step 0 is the file itself.

## Memory

`limits.maxWorkingBytes` defaults to 512 MiB and can go up to 1 GiB. Half of it
is for the operations and their tiles. The other half is for decoded rows,
custom blocks, outlines and output. A step that needs more fails before it
allocates, and the message says which limit to raise.

- An upright photo is decoded once from top to bottom for each pass. Only a
  band of rows is kept. A rotated or upside-down photo keeps up to 64 MiB of
  rows and is decoded again for each further part.
- A tiled or uncompressed scientific file reads the parts it needs.
- Some scientific files store the complete image as one compressed part, or as
  a few large ones. Their reader decodes a whole part for every tile. When the
  same bytes are read again for the next tile, larger areas are read at once
  and up to 64 MiB of them are kept. An image larger than that is decoded again
  for each further area, so it takes longer.
- `pixels()`, and `file()` with `maxBytes`, hold the complete result.
- The process uses more than this limit. Decoders, the encoder and JavaScript
  itself also need memory.

Counting objects in a 24 MP color JPEG took 2.8 seconds and about 210 MiB of peak process
memory on a desktop with Node.js 26.
