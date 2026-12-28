# What changed

## Quick Answer

Drop two pictures on [What changed](https://purejsimage.com/compare/). Your browser lines
up Before with After, shows the difference and counts changed pixels in the overlap.
You can also open one file and select two PDF pages, PSD layers or animation frames.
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

## Read a sheet

In Node.js, one picture can show every changed place: in the first picture, in the second picture
and as a difference. Red is brighter or another color, and blue is darker. The text above a place
gives its position in both pictures and its size. This needs version 0.30.0 or newer.

### A screen before and after an edit

![A purple button turns gray, a green switch turns off and $12 becomes $21](https://purejsimage.com/demo-data/app/changes/settings-sheet.webp)

```sh
npx purejsimage compare settings-before.png settings-after.png --sheet settings-sheet.png
```

Save [settings-before.png](https://purejsimage.com/demo-data/app/changes/settings-before.png) and
[settings-after.png](https://purejsimage.com/demo-data/app/changes/settings-after.png) first.
1.58% of the pixels differ, in three places: the button at (315, 621), the switch at (1051, 513) and
the price at (1082, 165).

### Two editions of a map

![A dashed trail is gone, North Hut is new and 2025 becomes 2026](https://purejsimage.com/demo-data/app/changes/map-sheet.webp)

```sh
npx purejsimage compare map-2025.png map-2026.jpg --align auto --sheet map-sheet.png
```

[The map of 2026](https://purejsimage.com/demo-data/app/changes/map-2026.jpg) is a JPEG, 20% smaller on
each side than [the PNG of 2025](https://purejsimage.com/demo-data/app/changes/map-2025.png).
88.65% of the pixels differ, with an estimated noise of 2 out of 255. Three places stand out: the
trail at (584, 256), the hut at (400, 168) and the year at (120, 64).

The same in JavaScript:

```js
import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const changes = openImage('map-2026.jpg').compare({ with: 'map-2025.png', align: 'auto' })
const sheet = await changes.look({ sheet: true })
await writeFile('map-sheet.png', sheet.bytes)
```

### A photo after strong compression

![The galaxy and five faint stars, which are weaker in the JPEG](https://purejsimage.com/demo-data/app/changes/galaxy-sheet.webp)

```sh
npx purejsimage compare galaxy.jpg galaxy-30.jpg --sheet galaxy-sheet.png
```

JPEG at quality 30 takes [the photo](https://purejsimage.com/assets/readme/hubble-galaxy.jpg) from 80 kB
to [16 kB](https://purejsimage.com/demo-data/app/changes/galaxy-30.jpg). 98.46% of the pixels differ, with
an estimated noise of 5 out of 255. No place stands out, so the list is empty. The sheet shows the
whole photo and, in yellow, the strongest differences. Faint stars lost light there.
Galaxy: NASA, ESA, S. Beckwith and the Hubble Heritage Team (STScI/AURA),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Compare two folders or two PDF files

The page compares two pictures. The command also takes two folders of pictures or two PDF files:

```sh
npx purejsimage compare photos-2025 photos-2026 --sheet changes.png
npx purejsimage compare manual-1.pdf manual-2.pdf
```

It says which pictures are the same, edited, moved, new or gone. For PDF files it also lists changed
words. This needs version 0.32.0 or newer.
[The guide](https://github.com/PureJsImage/PureJsImage/blob/main/docs/compare.md) explains the answer.

## Run it in Node.js

Save [before.png](https://purejsimage.com/demo-data/app/before.png) and
[after.png](https://purejsimage.com/demo-data/app/after.png) in the same folder.
This needs version 0.30.0 or newer. Expect three places and about 1.71% changed pixels.
Use `after-small.jpg` in place of `after.png` to see the same three edits with about 99.94%
of pixels differing. Add `tolerance: 0` to turn off the noise estimate.

```js
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const table = await changes.table()
console.log(table.rowCount - 1, 100 * table.row(0).different)
console.log(table.toCSV())
```
