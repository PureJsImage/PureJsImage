# What changed

## Quick Answer

Drop two pictures on [What changed](https://purejsimage.com/compare/). Your browser lines
up Before with After, shows the difference and counts changed pixels in the overlap.
You can also open one file and select two PDF scans, PSD layers or animation frames.
PDF pages count from one. Frames and datasets count from zero.

Try the [JPEG copy](https://purejsimage.com/demo-data/app/after-small.jpg) with the original
[harbor](https://purejsimage.com/demo-data/app/before.png). The copy is 60% as wide and tall.
Almost every pixel differs, but three changes stand out. Look for the light, window and boat.

**Automatic** estimates noise from compression and resizing in 8-bit color and gray pictures.
When it finds noise, the list and the difference picture show only the places that stand out.
The percentage still counts every difference. The page says how large and dark a mark must be to
show in these two pictures. Sharp edges can look changed. Choose **Every difference** to turn the estimate off, or **Fixed** to set your own limit.

Two scans of one page can have another paper color, light, contrast and sharpness. The page says
what differs everywhere, and the list shows what changed beyond that. The same works for a photo
that was made brighter or warmer before an edit.

Choose a changed place to outline it in both pictures. The table lists up to 20
of the largest changes, or five when Before is the smaller picture and noise was found.
Red shows a higher value in After and blue a lower one.
Save the comparison as PNG and the numbers as CSV. The first row covers the whole comparison.

Drag on a picture to skip an area, or enter its X, Y, width and height and choose **Skip area**.
With a fixed tolerance, a pixel counts when any channel differs by more than that value.
Turning or resizing a picture can introduce small differences. If the positions are unclear,
try comparing without alignment when the pictures already match in size and position.

## Run it in Node.js

Save [before.png](https://purejsimage.com/demo-data/app/before.png) and
[after.png](https://purejsimage.com/demo-data/app/after.png) in the same folder.
This needs a version after 0.29.0. Expect three places and about 1.71% changed pixels.
Use `after-small.jpg` in place of `after.png` to see the same three edits with about 99.94%
of pixels differing. Add `tolerance: 0` to turn off the noise estimate.

```js
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const table = await changes.table()
console.log(table.rowCount - 1, 100 * table.row(0).different)
console.log(table.toCSV())
```
