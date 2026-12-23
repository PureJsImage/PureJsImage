# Find a picture in another picture

## Quick Answer

Use `locate(part, { in: whole })` to find a crop, a copy at a different size or a picture on a page.
It returns `yes`, `no` or `unclear`. Read `reason` before acting on the result.
A match can cover only part of the two pictures. On `yes`, read `kind` before treating the files
as copies.

| Kind | What matched |
| --- | --- |
| `copy` | Most blocks with detail agree across most of the part. The files can differ in size, color or compression. |
| `variant` | Many distinct details line up, but the pixels differ. Check for an edit or another photo of the same subject. |
| `shared` | The pictures have a region in common. For example, two different pages may contain the same photo. |

This needs a version after 0.29.0. In a build of this branch, save this as `find.mjs` and run
`node find.mjs cutout.png poster.tif`. You can try the same detailed photo twice first.
Its top left should map to (0, 0).

```js
import { locate } from 'purejsimage'

const [part, whole] = process.argv.slice(2)
const found = await locate(part, { in: whole })
console.log(found.answer, found.reason)
if (found.answer === 'yes') {
  console.log(found.kind, found.corners, found.share)
  const { x, y } = found.toWhole(10, 20)
  console.log(x, y, found.toPart(x, y))
}
```

The shell command `purejsimage locate cutout.png poster.tif` prints JSON.
In a browser, import from `purejsimage/browser` and pass files or bytes.
For measured data, choose a plane on each side with `part` and `whole` options,
for example `locate(a, { in: b, part: { at: { z: 1 } }, whole: { at: { z: 2 } } })`.
These take the selections of `extract`. The comparison uses display brightness.
Changing the units or reversing the contrast can still give a match.

## Read the position

Coordinates count pixel edges from the top left of each selected view, after orientation.
The first pixel has its center at (0.5, 0.5). An explicit crop or level has its own origin and size.

- `corners` gives the four corners of the part in the whole, starting at the part's top left
  and going clockwise before the transform. They can lie outside the whole.
- `mirrored` means a horizontal reflection before rotation. `turn` is clockwise in degrees.
  `scale` is the length of the transformed horizontal unit vector before perspective division.
  For stretch or perspective use the point methods. `inverted` records reversed brightness.
- `inside` estimates the fraction of the part inside the whole. `same` is the fraction of blocks
  with detail in the overlap that agree. `share` estimates the fraction of the whole area of
  the part with matching detail. Blank areas contribute nothing to this last number.
- `regions` gives runs of matching blocks in part pixels. Map their corners with `toWhole`.
  They are approximate and can include margins. A variant can have few or no matching blocks.
- `matrix` survives JSON. For a point (x, y), divide both `a*x + b*y + tx` and
  `c*x + d*y + ty` by `1 + g*x + h*y`. The point methods are available on the live result.

The search uses views up to 800 pixels per side. It counts distinct corner matches in both pictures.
With few corners it looks for a connected patch of matching blocks. Scattered matches can give
`unclear`. A low `same` means few blocks agree. It does not measure
the accuracy of the position.
When a small cutout fits in a single native view, it can read that area of the whole again.
Readers that require a full plane still have their usual limits. Include distinctive surroundings
when the answer is unclear. Tiny crops, repeated text, large perspective changes and very smooth
pictures can give missed or wrong positions. A match alone cannot prove the files have the same origin.

## Compare after alignment

In Node, run the following with two files. In a browser pass another open image as `with`.

```js
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({
  with: 'before.png',
  align: 'auto',
  tolerance: 2,
  ignore: [{ x: 0, y: 0, width: 80, height: 20 }],
})
const table = await changes.table()
console.log(table.row(0))
if (table.rowCount > 1) console.log(table.row(1))
```

Auto alignment stops with a reason on `no` or `unclear`. It maps the current image to `with`
and samples the overlap with bilinear interpolation. Resampling can cause small differences.
The table gives `turn`, `scale`, `mirrored` (1 or 0), `shiftX`, `shiftY`, `same` and `inside`.
For different versions the comparison still runs. Read `table.report` for the reason.
The `variant` column is 1 for a variant and 0 for a copy or a shared region.
Read `x`, `y`, `width` and `height` in the current source file and `withX`, `withY`,
`withWidth` and `withHeight` in the other source. These are bounding rectangles.
Without `align`, the existing size and position rules apply. Numbered objects use their own comparison.

`ignore` skips rectangles in the current image before alignment. A pixel counts as changed
when a component differs by more than `tolerance` in sample units. The default is zero.
RGB tables include `ciede2000`, the mean CIEDE2000 difference assuming sRGB and D65 white.
Pixels within tolerance contribute zero. Structural similarity uses the original samples in
complete windows outside ignored regions.
