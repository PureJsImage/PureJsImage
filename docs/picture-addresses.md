---
unreleased: true
---

# Choose a picture once

## Quick Answer

Put the file and the selection in one object. For example, `{ file, page: 5 }` selects a
scanned page and `{ file, channel: 'R' }` selects the red channel of an OpenEXR file.
Pass the same address to `inspect`, `preview`, `convert`, `openView`, `openImage` or either
side of `locate` and `compare`. `run` takes one, and `runMany` takes a list of them. Use `readPoint` and `extract` for the original numbers in a dataset.

This needs a version after 0.29.0. Run this example in Node.js from the built repository.
The [sample file](../tests/fixtures/exr/rgb.exr) has two pixels.

```js
import { convert, inspect, openImage } from 'purejsimage'
import { readPoint } from 'purejsimage/inspect'

const file = 'tests/fixtures/exr/rgb.exr'
const red = { file, channel: 'R' }
console.log((await inspect(file)).message)
console.log((await readPoint(red, { x: 0, y: 0 })).value) // 2

const png = await convert(file, { format: 'png' })
const table = await openImage(file).compare({ with: png.bytes, align: 'auto' }).table()
console.log(table.row(0).different) // 0
```

The comparison uses the color picture. The first red sample is brighter than white.
Both views of the picture show it as 255. To compare the original samples, open the
channel on both sides.

## Build an address from inspect

| Picture | What to use |
| --- | --- |
| [PDF](pdf.md) scan | Use `{ file, page: 5 }` for page five. Check that the page has a supported scan. |
| PDF figure or dataset | Use `{ file, dataset: item.index }` for an item in `info.datasets`. Indexes start at zero. |
| [PSD](psd.md) layer | Use `{ file, dataset: layer.dataset }` for an item in `info.layers.items` that has a dataset. Layer indexes can differ. |
| [DNG](dng.md) sensor | Use `{ file, dataset: 0 }`. The file alone gives the camera preview or a developed picture. Numeric reads always use the sensor. |
| [OpenEXR](openexr.md) channel | Use the exact name, including a prefix such as `diffuse.R`. If two parts use that name, include the dataset. |

You can also select a `frame` or a page of a TIFF, choose axes with `axes`, fix positions with
`at`, or pick one `component` of a pixel. A photo has no `channel`. Its red, green and blue are
components 0, 1 and 2. Use `stored` for stored counts. In `openImage` and `openView`, `kind`
says what the numbers mean, such as `labels` for object numbers. Each call accepts the same choices it accepts
in its options. Put all choices in one place. A crop or an output size can still go
in the options.

A chain or saved program can have choices of its own. In `run` and `runMany` the choices of
the address take their place, so a program made from one figure runs on another.
`findCopies` gives absolute paths for a folder. For a list it keeps the paths you pass in.

With a local path in Node.js the address is plain JSON. In a browser use a File, Blob,
URL or bytes. A second image in a step such as `overlay` can also be an open image.
A string that names an earlier step refers to that step. Wrap the path in `{ file }`
to read a file with the same name.

For two copies of a flat layer, `align: 'auto'` can use the whole picture when the
pixels agree and the shapes match. A crop of a solid color has no unique position.
If `locate` returns `unclear`, include a distinctive edge or more of the picture.
