# Find a picture in another picture

## Quick Answer

Use `locate(part, { in: whole })` to find a crop, a copy at a different size or a picture on a page.
It returns `yes`, `no` or `unclear`. Read `reason` before acting on the result.
A match can cover only part of the two pictures. On `yes`, read `kind` before treating the files
as copies.

| Kind | What matched |
| --- | --- |
| `copy` | Most blocks with detail agree across most of the part. The files can differ in size, color or compression. |
| `variant` | Many details line up, but the pixels differ, or parts of the subject moved. It can be an edit or another photo. |
| `shared` | The pictures have a region in common. For example, two different pages may contain the same photo. |

This needs a version after 0.29.0. Put a photo `galaxy.jpg` and a part of it, `crop.jpg`, in a
folder. Save this there as `find.mjs` and run `node find.mjs`. You can try the same detailed photo
twice first. Its top left should map to (0, 0).

```js
import { locate } from 'purejsimage'

const found = await locate('crop.jpg', { in: 'galaxy.jpg' })
console.log(found.answer, found.reason)
if (found.answer === 'yes') {
  console.log(found.kind, found.corners, found.share)
  const { x, y } = found.toWhole(10, 20)
  console.log(x, y, found.toPart(x, y))
}
```

The shell command `purejsimage locate cutout.png poster.tif` prints JSON. To check the match, add
`--sheet NEW.png`, or `sheet: true` in code for `found.sheet.bytes`. This PNG shows the part, the
same place in the whole and the difference, also on `unclear`.
In a browser, import from `purejsimage/browser` and pass files or bytes.
For measured data, choose a plane on each side with the selections of `extract`,
for example `locate(a, { in: b, part: { at: { z: 1 } }, whole: { at: { z: 2 } } })`.
The comparison uses display brightness.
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

The search uses views up to 800 pixels per side and can read the area of the whole again.
With few matching corners it needs a connected patch of matching blocks.
A repeated pattern can fit in several places. On `unclear`, include more
of the surroundings or a distinctive mark. Tiny crops, smooth pictures and
large changes of perspective can give wrong positions even when `same` is high.

In another photo of a subject, near and far things move by different amounts. `locate` measures
this and says `variant`. `reason` says when the moves or the part are too small to decide.
A second photo from the same spot can still get `copy`.

## Compare after alignment

Use `align: 'auto'` when a copy may have changed size or position. Leave out `tolerance` to
look for local edits through compression noise. Read `table.report` first.

This example needs a version after 0.29.0. In Node, run it with two files named `after.png`
and `before.jpg`. In a browser pass another open image as `with`.

```js
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({
  with: 'before.jpg',
  align: 'auto',
})
const table = await changes.table()
console.log(table.report)
for (const place of table.rows().slice(1)) console.log(place)
```

The shell command `purejsimage compare before.jpg after.png --align auto --output changes.png`
prints the same numbers and writes the difference panel. Pass the reference
file (`with`) first and the current picture second.

Save the same photo as a JPEG. The first row can show differences at almost every pixel.
If no local change stands out, the table has just that row. Add a solid square to the photo and
save it again. Look for it in the next row and in `changes.look()`.

### Read the places

The first row measures the overlap. The next rows give up to 20 of the largest changed places.
For compression noise, the list stops at five if `with` is smaller. On 8-bit
RGB and gray pictures, `compare` looks for small differences spread across the picture, even
without `align`. If it finds them, the report and the `noise` column give an estimate out of 255.

The rows and the difference panel show the blocks that stand out from a small overall brightness
shift and from the usual error at sharp edges. Blocks start at 8 by 8 pixels and grow for pictures
that need more than 262,144 blocks. With no sign of noise, a single changed pixel still counts.

The report names a solid mark, such as 8 by 8 pixels and 40 of 255 levels, that would be listed
in at least 95 of 100 places of these pictures. Weaker marks, thin lines and changes of color alone
can be missed. `look({ sheet: true })`, or `--sheet NEW.png` in the shell, draws each place large in
both pictures, or the strongest rejected differences.

Set `tolerance: 0` to see every difference. Any explicit `tolerance` turns off the noise estimate.
A pixel then counts if a component differs by more than that many sample units.

### Compare two scans or photos

`compare` leaves changes in paper, light, contrast, sharpness and overall color out of the
places. It checks shadows and highlights against the whole picture and looks for nearby
pixels that changed color together. The first row still counts every difference.

For an almost blank page, include distinct marks across the page in both scans. With a small
turn, even scattered marks can give a position. Check the alignment in `changes.look()`.
If the scans already line up and have the same size, omit `align`.

The list skips the outer 8 pixels or more.
A gray scan loses color. If the pictures do not fit, every difference counts.

### Read the alignment and numbers

Auto alignment stops with a reason on `no` or `unclear`. It maps the current image to `with`
and samples the overlap with bilinear interpolation. Resampling can cause small differences.
The table gives `turn`, `scale`, `mirrored` (1 or 0), `shiftX`, `shiftY`, `same` and `inside`.
For different versions the comparison still runs. Read `table.report` for the reason.
The `variant` column is 1 for a variant and 0 for a copy or a shared region.
Read `x`, `y`, `width` and `height` in the current source file and `withX`, `withY`,
`withWidth` and `withHeight` in the other source. These are bounding rectangles.
Without `align`, the existing size and position rules apply. Numbered objects use their own comparison.

`ignore` skips rectangles in the current image when measuring differences. For example,
`ignore: [{ x: 0, y: 0, width: 80, height: 20 }]` leaves out a clock in the top left corner.
The first row still gives `different`, `mean`, `largest` and `similarity` before noise filtering.
RGB tables include `ciede2000`, the mean CIEDE2000 difference assuming sRGB and D65 white.
Pixels within tolerance contribute zero. Structural similarity uses the original samples in
complete 7 by 7 windows outside ignored regions, even with a tolerance. Without
a complete window, similarity is undefined. Leave some pixels outside `ignore`.
