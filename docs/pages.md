# Clean up a photographed or scanned page

## Quick answer

Use `straighten().evenLight()` for dark print on uneven paper. Add
`threshold({ below: 'local' })` for a mask of the ink. Keep the color copy if the page
has photos. These steps need version 0.30.0 or newer.

Save this as `clean.mjs` and run `node clean.mjs` beside a scan named `scan.png`.
In Node.js you can also open a [scanned PDF page](pdf.md) with
`openImage('scan.pdf', { page: 3 })`.

```js
import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage/blocks'

const page = openImage('scan.png').straighten().evenLight()
const ink = page.threshold({ below: 'local' })
const picture = await ink.calculate({ formula: '1 - image' })
  .file({ format: 'png', range: [0, 1] })
console.log(picture.report)
await writeFile('clean.png', picture.bytes)
```

Check that the text runs horizontally and that dots and fine lines survived.
A mask marks ink with 1. The formula makes the ink black and the paper white.
If you have Tesseract, run `tesseract clean.png stdout --dpi 300` on a 300 dpi scan.

## Choose the steps

Use full range 8 or 16 bit gray or RGB samples with no missing values. Use opaque paper.
The measurements ignore alpha. The steps read tiles. Angle, corner, light and layout
estimates use a gray copy at most 1,024 pixels on its longest side. Making it takes
up to 9 MiB. The decoder, tile cache and output need their own memory.
`pixels()` returns the whole result in memory.

- Use `rectify()` first for a light sheet on a darker surface. It checks contrast along
  four edges and fits the sheet to the input width and height. This can stretch it.
  It cannot undo a bend in the paper. The report gives the corners. If the outline is
  unclear, the pixels stay unchanged and a `CHECK` line asks for corners.
- Supply corners as `rectify({ corners: [{ x: 80, y: 40 }, { x: 320, y: 40 }, { x: 360, y: 280 }, { x: 40, y: 280 }] })`
  for a trapezoid in a 400 by 320 photo. Count clockwise from the top left. Positions
  are pixel edges. The image runs from (0, 0) to (400, 320).
- Use `removeBorders()` before straightening a flatbed scan. It paints rows and columns
  white from the edge while at least 80% of their pixels are dark. It leaves strips
  wider than 15% of the page or 8,191 pixels alone. The report lists all four widths.
- `straighten()` measures the clockwise angle of several lines up to 15 degrees either
  way and turns them back. Confidence measures how much the winning angle outscores
  a competing angle. It is a relative score. If the lines disagree or are missing,
  check the report. The step leaves the pixels alone when it cannot tell.
  The output keeps its size. Corners can be cut off and exposed paper is white.
  Both geometry steps start new pixel coordinates.
- `evenLight()` estimates white from the brightest tenth of each patch and blends
  the gains between patches. It limits the gain on midtones and strong colors.
  Check photo highlights and faint pencil marks.
- `threshold({ below: 'local' })` uses Sauvola on a 31 by 31 window in the current
  image. Edges reflect without repeating the last pixel. The cutoff is
  `mean * (1 + 0.2 * (standardDeviation / R - 1))`. It uses population deviation
  and R of 127.5 or 32767.5 for 8 or 16 bits. Values strictly below the cutoff
  count as ink. Color uses Rec. 709 gray unless you set `component`. Omit `above`.
- `despeckle()` removes isolated dark and light dots that differ from all eight
  neighbors by more than a quarter of the sample range. Check punctuation.
  It also works on masks, as do `removeBorders()` and `pageFacts()`.

## Find blank pages and spreads

Read `(await page.pageFacts().table()).row(0)`. A 1 in `empty` means very little
ink on light paper. Check the original before discarding it. A 1 in `twoPages`
means a wide page has print on both sides of a gap near the middle. A narrow dark
binding can run down the gap. Two columns can give the same result.
`splitX` is the first column of the right half, counting from zero in the current
image, or 0 if no split was found. The step leaves the image intact.

For the command line, save this as `page.json` and run
`purejsimage run page.json scan.png --out table=facts.csv`.
Use `purejsimage blocks rectify` to see the corner settings.

```json
{"version":1,"steps":[{"removeBorders":{}},{"straighten":{}},{"evenLight":{}},{"threshold":{"below":"local"}},{"despeckle":{}},{"pageFacts":{}}]}
```

## When cleanup helps

On page 4 of a NASA scan with a simulated shadow and 11.7 degrees of added rotation,
Tesseract reported 2 words before the example steps and 387 after. On the original
scan it reported 388 before and 384 after. These are word counts. Tesseract can
read a word incorrectly. Keep the original and compare both when accuracy matters.
