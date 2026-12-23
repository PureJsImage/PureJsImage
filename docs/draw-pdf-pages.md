# Draw a PDF page in bands

Use this preview in the source checkout to inspect scans and drawings. It needs a version
after 0.29.0. There is no package export yet. **Letters appear as boxes.** Read `notes`
before relying on a drawing. Use a PDF viewer to read the text.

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
`limits.maxWorkingBytes` bounds the drawing budget for paths, picture samples and bands.
The PDF object cache, decoder scratch space and buffers kept by the caller cost extra.

## Check what changed

Each note gives a kind, a count and a box in scaled page pixels. The box covers all occurrences.
For an unknown operator it can cover the entire clip or page. A missing font resource for visible
text stops the draw. The temporary font uses simple widths or an estimate. Box positions cannot
verify words or numbers.

## Colors, patterns and transparency

The preview draws all seven PDF shading types. A shading can fill a path as a pattern.
It can also cover the current clip with `sh`. The preview uses the background color of a
shading pattern. PDF ignores that color for `sh`. Mesh patches use small triangles, so a
curved edge can differ from a viewer at high zoom. Sampled functions use linear
interpolation. Cubic sampled functions are unsupported.

A tiling pattern can carry its own colors or take the fill or stroke color. Small cells
repeat from a saved sample. Large cells draw only where they meet a band. Fine stripes
can look different in two viewers because they round the spacing differently.

The preview blends in RGB. It draws all 16 standard blend modes, isolated and knockout
groups, alpha and luminosity masks, and saved annotation appearances. When a highlight
has only corners, the preview draws straight edges and adds a note. Groups share the
band budget. More nesting leaves room for fewer rows.

Separation and DeviceN colors use their tint functions. Overprint follows the default
RGB screen preview in Poppler. Turning on overprint alone adds no note. For a print proof,
check the separate inks in a viewer with overprint simulation. CMYK blending can give
different colors. The preview flags DeviceCMYK groups in `notes`.

Complex pages can reach a work limit when reading bands. Try a smaller region or scale.
