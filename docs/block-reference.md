# Block reference

Every step that can follow `openImage`, and how to write your own. Start with the
[blocks guide](blocks.md) for a complete program. `openImage` and `run` also come from
`purejsimage/blocks`. `defineBlock` and `describeBlocks` come only from there.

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
| `matchColor` | Give an image the brightness and colors of another one, so that both can be compared by eye: each channel gets the histogram of the same channel in "with". The other image can show another place and have another size. Do not measure brightness after it. Whole numbers of 8 and 16 bits match exactly. Other values are counted in 65,536 steps, so single samples far from the others can be off, and the report says by how much. A missing sample stays missing. | `with` |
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
| `merge` | Draw images with one value per pixel in one color each and add them up, such as the channels of a microscope or the bands of a satellite. Every image is named, also the one before this step: use "source" or its name. The report says which values are drawn as black and as full color, and how many lie outside. The images must have the same pixels. A missing sample adds no light. | `red`, `green`, `blue`, `cyan`, `magenta`, `yellow`, `gray`, `ranges` |
| `overlay` | Draw another image over this one, partly transparent: marked pixels of a mask in one color, numbered objects in a color each, or measured values in a palette. Both images must have the same pixels. Where the other image is missing, not marked or background, this image stays as it is. The report says which values the palette covers and how many lie outside. | `with`, `opacity` = 0.5, `color`, `palette`, `range` |
| `montage` | Put pictures in rows, centered in equal cells. Include the preceding image by name. Missing values are black. | `images`, `columns`, `labels`, `gap`, `size`, `background` = #ffffff |
| `text` | Write a label in one corner on a contrasting background. Missing pixels are black. | `text`, `position` = top-left, `size`, `color` = #ffffff |
| `scaleBar` | Draw a horizontal bar with its length in the unit of the image, or in pixels without a known scale. Missing pixels are black. | `length`, `position` = bottom-right, `size`, `color` = #ffffff |
| `compare` | Find out how two images of the same place differ. The first row of the table describes the whole image: the share of pixels that differ, the mean and the largest difference, and the structural similarity, which is 1 for equal images. Up to five more rows give the largest changed rectangles. Numbered objects are matched instead: matched, missed and extra objects, and F1. The picture shows "with", this image and the difference, where red is higher and blue is lower than in "with". A pixel that is missing in only one image differs. | `with`, `size` = 1568 |
| `expect` | Fail when a result is not as expected, so that a saved program can check new files. It runs for every kind of result. The image and the table go on unchanged. A missing pixel is not marked. When it fails, a file that goes to a sink is aborted and not closed. | `rows`, `marked` |

An area without valid samples gives a `statistics` row with `finiteCount` 0 and
`NaN` for the minimum, maximum, mean and deviation. The mean or deviation is
also `NaN` when the samples are too large to add up. JSON has no `NaN`, so
`JSON.stringify(table)` writes `null`.

`threshold` needs `above`, `below` or both.

## Figures

With a single channel at least 160 by 100 pixels, each line after `mask` makes a picture.
Call `.file({ format: 'png' })` on any of them to get the PNG bytes in `result.bytes`.

```ts
import { openImage } from 'purejsimage/blocks'

const file = await openImage('signal.tif', { dataset: 0 })
const mask = file.threshold({ above: 40 })
const channels = file.merge({ red: 'source', green: mask })
const marked = file.overlay({ with: mask, color: '#ff8000' })
const pair = file.montage({ images: ['source', mask], labels: ['Signal', 'Mask'] })
const panel = file.text({ text: 'A' })
const scaled = file.scaleBar()
const result = await scaled.file({ format: 'png' })
```

In `channels`, red shows the signal and green shows the mask. In `marked`, orange covers
half of each marked pixel. Labels sit below the panels in `pair`. Use `scaleBar` on each
image before making a montage. A montage has no common scale.

`length` uses the horizontal pixel size in the file after any resize or turn. The bar rounds
to the nearest pixel. Without a known length unit it counts output pixels and says `px`.
Check the unit and pixel count in the report. A label that cannot fit gives an error.

## Colors and other values per pixel

`component` is optional and selects one value of each pixel.

| Image | Without `component` |
| --- | --- |
| Gray, or one measured value | That value is used. |
| Red, green and blue | Gray is used, with the Rec. 709 weights of `grayscale()`. Alpha is left out. |
| Several other values, such as elevation and uncertainty | The step fails and lists the values to choose from. |

The choice changes the result. In the galaxy photo of the guide, gray gives 7 spots, red (0) gives 4,
green (1) gives 8 and blue (2) gives 20. The report says when gray was used. Set `component`, or add
`gray()` first, to make the choice visible in the saved program too.

## CHECK lines

A `CHECK` line in a report names something that is often a mistake. There is at most one of each
kind.

| `CHECK` line | When it appears |
| --- | --- |
| Nothing is marked, or no objects | A step found nothing. |
| Marked pixels | Under 0.01% or over 60% of the pixels are marked. For objects the limit is 50%. |
| Small objects | Over half of the objects are under 10 px. |
| One large object | It holds over 40% of the marked area, and three times its even share. |
| Large objects with dents | They hold over 20% of the marked area, and no `split` step came before. |
| Largest value | Over 1% of the samples in a mean or maximum have the largest value of 8 or more bits, such as 255 or 4,095. |
| Colors read as gray | Over a fifth of the color differences do not show in gray. |
| Missing samples | Over half are missing, or over 10% when the result is a share of the image. |
| Slices or channels | The file has several and the program chose none. |

The limits were tested on 60 programs that nobody used to choose them. The lines named 29 of 30 wrong
programs, and 3 of 30 right ones by mistake. They cannot see that the wrong channel or slice was
read, or that a threshold is a little too low.

## Arrays without axis names

NumPy, MATLAB and many HDF5 files hold plain arrays. They do not say which axis runs across.
`openImage` and `convert` use the same rules:

| Array | What happens |
| --- | --- |
| 2D, or 2D with extra axes of length 1 | It is read as rows by columns, and the report says so. |
| A stack, such as 100 x 480 x 640 | The error `CHOOSE_PLANE` asks for a position, such as `at: { axis0: 50 }`. |
| Colors, such as 480 x 640 x 3 | `CHOOSE_PLANE` too. Choose one color, or read the axis as colors. |

```js
import { openImage } from 'purejsimage/blocks'

// 12 rows, 16 columns and 3 colors, written by numpy.save
const colors = await openImage('colors.npy', { at: { axis2: 'all' }, kind: 'color' }).pixels()
console.log(colors.width, colors.height, colors.data.length) // 16 12 576
const green = await openImage('colors.npy', { at: { axis2: 1 } }).pixels()
console.log(green.data[0]) // 50
```

An axis that is read as colors needs 3 positions for red, green and blue, or 4 with opacity. NumPy
and HDF5 axes are named `axis0`, `axis1` and so on. MATLAB axes are `row`, `column` and `dim3`. Add
`axes: ['axis1', 'axis0']` to set the axes that run across and down yourself.

## Maps with the southern row first

Some maps store their southern row first. `file()` and `look()` draw them with north at the top.
`region`, object positions and `pixels()` still count rows in the order of the file, so row 0 is at
the bottom of the picture. The caption in `look()` says so.

## Stacks

`at: { z: 'all' }` opens every plane along an axis, and several axes can be `'all'`. Each step then
runs on every plane, and `project` joins them. `file()` writes the planes as `ome-tiff` or
`ome-zarr`. Every other result needs one plane.

```js
import { folderSink, openImage } from 'purejsimage/blocks'

const { width, height, report } = await openImage('raman.wdf', { at: { shift: 'all' } })
  .calculate({ formula: 'image / 2' })
  .file({ format: 'ome-zarr', sink: folderSink('half.ome.zarr') })
console.log(width, height, report.includes('4 planes')) // 3 2 true
```

The files hold real values with their unit. With `stored: true` they hold the numbers of the source
and its scale and offset, where GDAL and xarray look for them.

An automatic number such as `threshold({ above: 'otsu' })` would differ from plane to plane, so it
is refused. Set the number, or choose one plane.

## Read a program as OME-Zarr

`zarrStore(view)` gives the files of an OME-Zarr 0.5 image without writing any. Each chunk is
calculated when somebody asks for it, and holds the exact samples of one tile. Programs that read
Zarr can then open any file that `openImage` reads, with your steps applied.

```js
import { openImage, zarrStore } from 'purejsimage/blocks'

const view = await openImage('galaxy.jpg').blur({ sigma: 2 }).view()
const store = zarrStore(view)
const { shape } = JSON.parse(new TextDecoder().decode(await store.get('0/zarr.json')))
console.log(shape.join()) // 472,696
await view.close()
```

A small server makes the store readable for other programs while the view is open:

```javascript
import { createServer } from 'node:http'

createServer(async ({ url }, response) => {
  try {
    const bytes = await store.get(url.replace('/galaxy.zarr/', ''))
    response.writeHead(bytes ? 200 : 404, { 'content-length': bytes?.length ?? 0 }).end(bytes)
  } catch {
    response.writeHead(500).end()
  }
}).listen(8080, '127.0.0.1')
```

GDAL opens it as `ZARR:"/vsicurl/http://127.0.0.1:8080/galaxy.zarr/0"` when
`GDAL_DISABLE_READDIR_ON_OPEN` is `EMPTY_DIR`. A reader takes a missing chunk as empty, so answer
404 only when `get()` gives nothing, and 500 when it fails.

- Level 0 is the full size. `view.levels[0].exact` is `false` when an automatic number came from a
  smaller level, as for images above about 33 megapixels.
- The steps run on each smaller level by itself, so those are previews.
- One view shows one plane. Close the view when you are done.

## Many files, or one axis

`runMany(files, program, options)` runs a chain or a saved program on each file and joins the rows.
It reads one file at a time and keeps the tables and reports in memory.

```js
import { openImage, runMany } from 'purejsimage'

const mean = openImage('raman.wdf').statistics()
const spectrum = await runMany('raman.wdf', mean, { each: 'shift' })
console.log(spectrum.rowCount) // 4
console.log(spectrum.report)
```

- `files` is a path, a folder, a `File`, a `URL`, bytes, or a list of them. For a name of your own,
  use `{ name: 'left', input: file }`.
- A folder is read with its subfolders. Its files are sorted by name. `skipped` lists notes and
  other files left out of the scan, with a reason. A file you name directly is never skipped.
- `each` runs once for every position on an axis, such as `z`, `time` or `frame`. The table has
  a column with that name.
- `failed` lists each file or position without a result, with `file`, `code` and `message`.
- Each column keeps the unit shared by the most results. Results without a unit count as one group.
  In a tie, the first of the tied units in file order wins. Results with a different unit go
  into `failed` with code `OTHER_UNIT`. Run those files separately to get their rows.
- `results` has the `program`, `report` and `rowCount` of each file. An automatic threshold is found
  in each file again, and that `program` holds the number.
- `toCSV()`, `toJSON()`, `rows()` and `column(name)` read the table.
- An unknown block or parameter stops the run before the first file.

## Numbers for a model

`pixels` with a `type` gives the input of a neural network:

```js
import { openImage } from 'purejsimage'

const input = await openImage('galaxy.jpg')
  .resize({ width: 224, height: 224, fit: 'cover' })
  .pixels({
    type: 'float32',
    layout: 'nchw',
    scale: 1 / 255,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
  })
console.log(input.shape.join(' x ')) // 1 x 3 x 224 x 224
```

| Option | Meaning |
| --- | --- |
| `type` | `float32` or `uint8`. Whole numbers are rounded, and cut off at 0 and 255. |
| `layout` | `hwc` (the default), `chw`, `nhwc` or `nchw`. `n` is a first axis of length 1. |
| `scale`, `mean`, `std` | Each number is `(sample * scale - mean) / std`. `mean` and `std` take one number, or one for each component. |
| `missing` | The number for a missing sample. Without it, `float32` holds `NaN` and `uint8` holds 0. |
| `background` | The color behind transparent pixels. White by default. Alpha is left out. |

`data` is the typed array and `shape` its size. `changes` says when values were cut off or missing.
Without `type`, `pixels()` gives the samples as they are stored.

## Write your own block

Write one loop over a typed array. It runs on each component of each tile.

```js
import { defineBlock, openImage } from 'purejsimage/blocks'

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

const chain = openImage('galaxy.jpg')
  .use(localContrast, { radius: 6 })
  .threshold({ above: 20 })
  .objects()
console.log((await chain.table()).rowCount) // 2177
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

## What uses memory

- A photo is decoded from top to bottom for each pass, and only a band of rows is kept. One that is
  stored sideways or upside down needs more rows, up to the whole picture.
- A tiled or uncompressed scientific file reads the parts it needs. An image in one compressed part
  is decoded whole.
- `pixels()` and `file({ maxBytes })` hold the complete result.
- The process uses more than `limits.maxWorkingBytes`, for decoders, the encoder and JavaScript.
