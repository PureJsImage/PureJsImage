# Draw a PDF page in bands

Use this preview in the source checkout to draw text, scans and graphics. There is no
package export yet. **Read `notes` before relying on a page**, especially for numbers
in a table or values in a form.

## Write a page to a file

Run this from the repository root in Node.js 26 with a local `paper.pdf`. It writes the first
page as an RGB file in PPM format. Check its dimensions with `magick identify page.ppm`.

```sh
node --input-type=module <<'JS'
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs'
import { openPdfPages } from './src/pdf-pages/index.ts'

const paper = await openPdfPages(readFileSync('paper.pdf'))
try {
  const { width, height, dataset, notes } = await paper.draw(1, { width: 1200 })
  console.log(notes)
  writeFileSync('page.ppm', `P6\n${width} ${height}\n255\n`)
  for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    appendFileSync('page.ppm', band.data)
    band.release?.()
  }
} finally {
  paper.close()
}
JS
```

The input can be bytes, a browser File or Blob, or an ImageSource. The reader loads the PDF
once. `paper.pages` lists page numbers starting at 1, clockwise rotation and the size in points
after cropping and rotation. By default one point becomes one pixel.

## Choose an area

Give `draw` one of `width`, `height` or `scale`. The other side rounds up. To read a detail,
add `region: { x: 100, y: 200, width: 300, height: 150 }`. All four numbers are whole pixels
of the scaled page, measured from the upper left. The background defaults to white.
Use `background: [240, 240, 240]` for light gray.

The dataset starts at the upper left of the chosen region. You can pass `x`, `y`, `width`
and `height` to `readPlane` for a smaller area. The reader reuses a band after you release it.
Copy any bytes you need to keep first. A dataset stays readable after the document closes.

Pass an abort signal as `signal` when opening, drawing or reading. Use `limits.maxInputBytes`
when opening. Set `limits.maxPixels` and `limits.maxDecodedBytes` for the output region.
`limits.maxWorkingBytes` sets a budget for paths, font data, picture samples and bands.
Small letters can share up to 4 MiB of masks per page. Type 3 letters reuse the instructions
in the file and draw them again with the current position, color and clip.
The PDF object cache, decoder scratch space and buffers kept by the caller cost extra.

## Check what changed

Each note gives a kind, a count and a box in scaled page pixels. The box covers all occurrences.
For an unknown operator it can cover the entire clip or page.

For example, `Font Helvetica replaced` counts the glyphs drawn with the built-in alphabet
in the requested area. Spaces with no ink do not count. The reader uses the widths in the PDF
when available. A box in a word marks a shape it could not find. Check the original before
quoting that word. If the reader cannot identify any visible letters, the draw can fail.
Try saving the PDF with embedded fonts and character maps.

To supply a missing font, pass its bytes when opening the document, as in
`openPdfPages(bytes, { fonts: { Helvetica: fontBytes } })`. See [PDF page fonts](pdf-page-fonts.md)
for the formats and limits. The reader never looks up fonts on your computer.

Pictures can have masks and constant opacity. Blending, transparency groups, graphics state
soft masks, overprint, patterns and shadings can change the result. Check the notes for these
effects and for annotations without a saved appearance. A form shows the appearance saved
in the PDF. When a note warns that a value may be out of date, check it in a PDF viewer.
Complex pages can reach a work limit when reading bands. Try a smaller region or scale.
