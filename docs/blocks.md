# Find, measure and draw objects in any image

`open` from `purejsimage/blocks` opens every file that [`inspect`](inspect.md) opens. Steps such as
`blur`, `threshold` and `objects` follow. The result is a table, a file, the pixels or a picture of
every step. The chain saves as JSON. It needs a version after 0.28.0.

```js
import { writeFile } from 'node:fs/promises'
import { open } from 'purejsimage/blocks'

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

The sample is the [Whirlpool Galaxy JPEG](https://purejsimage.com/assets/readme/hubble-galaxy.jpg).
`steps.png` shows every step side by side. A wrong threshold is easy to see there and hard to see
in a count. In a browser, `open` takes a `File`, `Blob`, `Uint8Array` or `URL` instead of a path.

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

```js continued
const band = await open('raman.wdf', { at: { shift: 2 } })
console.log((await band.statistics().table()).row(0).mean) // 23.5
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
| `component` | Keep one value of each pixel, such as the red of a color or the real part of a complex number. Its samples do not change, and missing samples stay missing. | `index` |
| `resize` | Make an image smaller. Nothing is enlarged. A photo is resized as resize() does it, and other samples are averaged. Missing samples are left out of an average. A mask becomes the share of marked pixels, and numbered objects keep their numbers. Later window sizes count resized pixels. Positions and areas still count full-resolution pixels. | `width`, `height`, `fit` = inside, `background` |
| `flip` | Mirror an image. No sample changes. Positions, axes and tables still refer to the source, so a row of a table still works as a region. A map is turned north up before. | `direction` |
| `rotate` | Turn an image clockwise. Multiples of 90 change no sample, and positions still refer to the source. Any other angle mixes four pixels into one, enlarges the image and leaves its corners empty: transparent in colors, missing in values, 0 in masks and numbered objects. Positions count pixels of the new image then. A map is turned north up before. | `degrees` |
| `gray` | Turn colors into one gray component with Rec. 709 weights, as grayscale() does. Alpha is left out. A gray image stays as it is. A pixel is missing when all of its colors are. |  |
| `blur` | Smooth one component with a Gaussian that reaches four sigma. The nearest edge pixel repeats outside the image. A missing sample stays missing, and its neighbours use the samples that are present. | `sigma`, `component` |
| `median` | Replace each sample by the median of the square around it. Removes single wrong pixels and keeps edges sharp. Only samples inside the image that are present count, and an even number of them gives the mean of the middle two. A missing sample stays missing. | `radius`, `component` |
| `sharpen` | Make edges stronger: add the difference between the image and a blurred copy of it. Colors stay in their range and opacity does not change. Measured values may go beyond their old range, so do not measure brightness after it. A missing sample stays missing, and the edge of the image repeats outside. | `sigma` = 1, `amount` = 1 |
| `matchColor` | Give an image the brightness and colors of another one, so that both can be compared by eye: each channel gets the histogram of the same channel in "with". The other image can show another place and have another size. Do not measure brightness after it. A missing sample stays missing. | `with` |
| `subtractBackground` | Make an uneven background flat, so that one threshold suits the whole image. "size" is for light that changes from place to place, and "surface" is for a tilted or bent height map. The result is the difference from the background, so it is near zero where there are no objects. Missing samples do not count and stay missing. | `size`, `surface`, `percentile`, `component` |
| `calculate` | Calculate every sample with a formula. "image" is the present image, and "with" gives names to other images of the same place. The formula takes + - * / ( ), abs, sqrt, log, exp, min, max and pow. Results are float64. A sample that is missing in one of the images stays missing. Alpha is left out. | `formula`, `with` |
| `match` | Resample the image onto the pixels of another image in the same coordinate system. Values and colors are interpolated, and averaged when the new pixels are larger. Masks and numbered objects take the nearest pixel, so read a file of classes with the kind "labels". Pixels outside the image are missing, and missing pixels stay missing. When only one image has a position and both have the same size, the position is taken over and no sample changes. | `with` |
| `project` | Combine all positions along one axis, such as z or time, into one image: the maximum, the minimum or the mean of each pixel. Open the file with "at": { "z": "all" }. One plane is in memory at a time. Missing samples are left out, and a pixel that is missing everywhere stays missing. | `method`, `axis` |
| `mask` | Keep the pixels that a mask or numbered objects mark. All others become missing, so later steps leave them out. In an image that is a mask or numbered objects itself, they become 0. | `with` |
| `threshold` | Mark pixels strictly above or strictly below a value, or between two values when both are set. 'otsu' and 'li' find the value that separates two groups in the whole image. { deviations: n } is n noise deviations above the median, or below it for "below". The deviation is 1.4826 times the median distance from the median. The result is 1 where the test passes and 0 elsewhere, including missing samples. | `above`, `below`, `component` |
| `morphology` | Grow or shrink the marked pixels of a mask with a disc. 'open' removes marks that the disc does not fit in, and 'close' fills narrow gaps. Pixels outside the image and missing samples count neither as marked nor as background, so an object at the edge is not worn away there. A missing sample is never marked. | `operation`, `radius` |
| `fillHoles` | Mark the background that is closed in by marked pixels. A hole is closed when no way over the sides of pixels leads to the edge of the image, so a gap at a corner does not open it. Missing samples count as background. | `maxArea` |
| `split` | Separate round objects that touch, and number the parts. An object is cut where it is narrow: each part has its own middle, and the cut follows the lowest distance to the edge between them. Works best on round objects of similar size, so check the outline. Holes and rough edges make extra parts: use blur and fillHoles first. Numbered objects are never joined. | `depth` = 1 |
| `objects` | Find groups of touching marked pixels and measure each one. Use threshold first. Numbered objects stay apart, even where they touch. Gives a table with one row per object, and a picture of the numbers. Missing samples of a measured image are left out. | `connectivity` = 8, `measure` |
| `keep` | Keep the objects that fit, in the table and in the picture. Use it after objects. The limits themselves fit. The objects that stay have the same numbers as before. Every column of the table can have limits, such as aspectRatio: { max: 2 }. When several are set, an object must fit all of them. | `area`, `touchingEdge` |
| `statistics` | Measure one component: sample counts, minimum, maximum, mean and population standard deviation of the samples that are present. Gives a table with one row. The image goes on to the next step. | `component` |
| `outline` | Draw the edges of marked pixels or numbered objects on the source picture or on a named earlier image. Use it after threshold, objects or keep, and look at the result before you trust a count. | `on` = source, `width` = 1, `color` = #00ff00, `fill` = 0 |
| `compare` | Find out how two images of the same place differ. The first row of the table describes the whole image: the share of pixels that differ, the mean and the largest difference, and the structural similarity, which is 1 for equal images. Up to five more rows give the largest changed rectangles. Numbered objects are matched instead: matched, missed and extra objects, and F1. The picture shows "with", this image and the difference, where red is higher and blue is lower than in "with". A pixel that is missing in only one image differs. | `with`, `size` = 1568 |
| `expect` | Fail when a result is not as expected, so that a saved program can check new files. It runs for every kind of result. The image and the table go on unchanged. A missing pixel is not marked. | `rows`, `marked` |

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

```js continued
const row = table.row(0)
const closeUp = await image.region(row).file()
```

Areas and positions also come in the unit of the file when both axes have the
same one. A HeLa height map in metres has `physicalArea` in m².
On a smaller `level`, `sigma` and the outline width count pixels of that level.

## Save a chain and run it again

```js continued
import { run } from 'purejsimage/blocks'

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
import { defineBlock, open } from 'purejsimage/blocks'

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
console.log((await chain.table()).rowCount) // 2188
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
