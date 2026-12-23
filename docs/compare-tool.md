# What changed

## Quick Answer

Drop two pictures on [What changed](https://purejsimage.com/compare/). Your browser lines
up Before with After, shows the difference and counts changed pixels in the overlap.
You can also open one file and select two PDF scans, PSD layers or animation frames.
PDF pages count from one. Frames and datasets count from zero.

Choose a changed place to outline it in both pictures. The table lists up to five
of the largest changes. Red shows a higher value in After and blue a lower one.
Save the comparison as PNG and the numbers as CSV. The first row covers the whole comparison.

Drag on a picture to skip an area, or enter its X, Y, width and height and choose **Skip area**.
A pixel counts when any channel differs by more than the tolerance in sample units.
Turning or resizing a picture can introduce small differences. If the positions are unclear,
try comparing without alignment when the pictures already match in size and position.

## Run it in Node.js

Save [before.png](https://purejsimage.com/demo-data/app/before.png) and
[after.png](https://purejsimage.com/demo-data/app/after.png) in the same folder.
This needs a version after 0.29.0. Expect three places and about 1.71% changed pixels.

```js
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const table = await changes.table()
console.log(table.rowCount - 1, 100 * table.row(0).different)
console.log(table.toCSV())
```
