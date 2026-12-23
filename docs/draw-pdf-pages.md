# Draw a PDF page in bands

Use this preview in the source checkout to draw text, scans and graphics. There is no
package export yet. **Read `notes` before relying on a page**, especially for numbers
in a table or values in a form.
Use [paper.text](#find-a-word-and-draw-its-surroundings) to read words and find their positions.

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
A note inside a repeating pattern covers the requested region. Its count applies
to one cell, even when the drawing repeats that cell many times.

For example, `Font Helvetica replaced` counts the glyphs drawn with the built-in alphabet
in the requested area. Spaces with no ink do not count. The reader uses the widths in the PDF
when available. A box in a word marks a shape it could not find. Check the original before
quoting that word. If the reader cannot identify any visible letters, the draw can fail.
Try saving the PDF with embedded fonts and character maps.

To supply a missing font, pass its bytes when opening the document, as in
`openPdfPages(bytes, { fonts: { Helvetica: fontBytes } })`. See [PDF page fonts](pdf-page-fonts.md)
for the formats and limits. The reader never looks up fonts on your computer.

If a form, annotation, shading, pattern or font is damaged, the preview can skip it and
draw the rest. Check the box in a PDF viewer before using the result. A note can cover
the whole page when the file gives no bounds. A page with only unreadable content
can still fail. Cancellation and work limits stop the draw.

For a form, [check the field value and its saved picture](#read-a-filled-form-or-a-comment).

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

## Large maps

The preview can read a large map one content stream at a time. It can replace several
short lines with one segment when the intermediate points stay within an eighth of
a pixel. Check the map at a larger scale if a note mentions dense paths.

A large spot color JPEG can be read at a reduced size. The preview reads the rows of
a compressed gray mask separately. This avoids keeping a second full size picture.
For pictures above 24 million pixels, draw at most a quarter of the source width
and height. The upper limit is 160 million pixels. These limits apply to supported
8-bit images that can be reduced during decoding.

Complex pages can reach a work limit when reading bands. Try a smaller region or scale.
A smaller region still needs the page instructions. Split a map into sheets if the
instructions alone exceed the limit.

## Find a word and draw its surroundings

Use `await paper.text(1, { width: 1200 })` to find words without decoding pictures or
painting the page. This source preview needs a version after 0.29.0. Run the example in
Node.js 26 from the repository root. Choose a PDF with the word `Figure` on page one,
or change the file, page and word on the first line. Open `detail.ppm` to check the result.

```sh
node --input-type=module - paper.pdf 1 Figure <<'JS'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { openPdfPages } from './src/pdf-pages/index.ts'

const [, , file, number, target] = process.argv
const paper = await openPdfPages(readFileSync(file))
try {
  const page = Number(number)
  const text = await paper.text(page, { width: 2400 })
  console.log(text.notes)
  const hit = text.lines.flat().find(([word]) => word === target)
  if (!hit) throw Error('Try another word or check the page number and notes.')
  const [, left, top, w, h] = hit
  const x = Math.max(0, left - 160)
  const y = Math.max(0, top - 80)
  const width = Math.min(text.width, left + w + 160) - x
  const height = Math.min(text.height, top + h + 80) - y
  const region = { x, y, width, height }
  const { dataset, notes } = await paper.draw(page, { width: 2400, region })
  console.log(region, notes)
  writeFileSync('detail.ppm', `P6\n${width} ${height}\n255\n`)
  for await (const band of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    appendFileSync('detail.ppm', band.data)
    band.release?.()
  }
} finally {
  paper.close()
}
JS
```

`text` takes the same `width`, `height`, `scale` and `region` as `draw`. It returns
`{ width, height, lines, notes }`. Each line is an array of words in estimated reading
order. Each word is `[text, x, y, width, height]` in whole pixels from the upper left of
the returned picture. Add the region's x and y to go back to full page coordinates.
Boxes use the font's advances and height. They can include white space or miss some ink.

- Read the page with `lines.map(line => line.map(w => w[0]).join(' ')).join('\n')`.
  Line breaks keep their hyphens. Latin ligatures such as ﬁ become separate letters.
- Search `lines.flat()` for consecutive words across lines. For the enclosing box use
  the smallest x and y and the largest x + width and y + height of the matches.
- To read a table, [check the row and the column](#read-a-table).
  To select whole words inside a rectangle, check both corners of each word.

PDFs often give only letter positions. The reader starts with the main direction
of the page. It favors horizontal text over short labels at other angles. It looks
for gaps between columns and reads rows of numbers across. Check the drawing when
a caption, table or heading could belong to more than one column.

A separately positioned citation or exponent can have its own box on the same
line. When the PDF uses text rise to lift or lower a letter, it can join the word
it touches. Water can read as `H2O`. Check the drawing for formulas. Both a
subscript and a superscript can give `x2`. Some TeX fonts have no character map.
The reader tries glyph names and known Computer Modern slots. Check signs and
stacked fractions before using a formula.

For a search across a hyphenated line break, try both the printed form and
`last.slice(0, -1) + first` when the last word ends in `-` and the next line starts
with a letter. Keep both boxes. Check that the lines belong to the same paragraph.
The hyphen in a name or a part number can be part of the spelling.

Hebrew and Arabic letters follow their positions from right to left. Search in
typing order with `word.includes('العربية')` to allow for a trailing comma.
Arabic presentation forms become ordinary letters.
Digits and Latin text keep their left to right order. Check mixed lines and
punctuation against the page. A replacement supplied by the PDF in ActualText
takes precedence. Its words share the available space by character count on a
horizontal line. Cropping keeps each word at its original position on that line.
For other angles the words can share one box.

Invisible scan text counts. Unknown letters appear as � with a count and font in
`notes`. Complex clips use bounds and can leave extra words. Missing character maps,
unusual sizes and approximate clips also give notes. An empty `lines` array means
the area has no readable text. A scan without a text layer needs a separate OCR tool.

## Read a table

Start with `paper.text(page)`. Check `notes` before quoting a number. Invisible
text can come from OCR and can have a different decimal point or sign from the scan.
Compare the word box with the same region of `paper.draw(page)`.

Run this example in Node.js 26 from the source checkout. It makes a two-column
PDF. The first row gives `West` and `-12,5%`. The second amount is `+3,2%`.

```sh
node --input-type=module <<'JS'
import { openPdfPages } from './src/pdf-pages/index.ts'
import { pageFile } from './tests/helpers/pdf-page.ts'

const bytes = pageFile(
  'BT /F 8 Tf 5 80 Td (West) Tj 50 0 Td (-12,5%) Tj -50 -15 Td (East) Tj 50 0 Td (+3,2%) Tj ET',
  '/Font<</F<</BaseFont/Courier>>>>',
)
const paper = await openPdfPages(bytes)
try {
  const { lines, notes } = await paper.text(1)
  console.log(notes)
  for (const line of lines) {
    const label = line.filter(([, x]) => x < 50)
    const amount = line.filter(([, x]) => x >= 50)
    console.log(label, amount)
  }
} finally {
  paper.close()
}
JS
```

Each line holds words in reading order. A cell can contain several words. Use
column positions from the heading to group them. Blank cells have no word, so
counting words can put a value in the wrong column. Thin spaces between digits
drop out of a number. Decimal commas stay in the text. Check the units and the
decimal convention before converting to a number.

Rows come from letter positions. A wrapped heading can occupy two lines. Nearby
tables or prose can share a line. Use `region` to limit the result to one table,
including a little space around the outer letters.

## Read a filled form or a comment

Check the drawing notes before using a number. A PDF can store a field value and a
separate picture of that field. When there is no picture, the preview draws the value.
When the form requests new pictures with `NeedAppearances`, the preview keeps a picture
whose text matches and replaces one whose text differs. Otherwise it keeps the saved
picture. A note says which version it used when they differ. A single note counts the
fields drawn from values and gives their combined box. Font and size can vary by viewer.

Run this example in Node.js 26 from the source checkout. It uses a generated form with
the word `Old` in the picture and `New` in the field. The first line should show `New`
with its box. The notes should say that the preview drew the value.

```sh
node --input-type=module <<'JS'
import { openPdfPages } from './src/pdf-pages/index.ts'
import { samples } from './tests/helpers/pdf-annotations.ts'

const paper = await openPdfPages(samples.stale)
try {
  const { lines } = await paper.text(1)
  const { notes } = await paper.draw(1)
  console.log(lines.flat())
  console.log(notes)
} finally {
  paper.close()
}
JS
```

- Text fields can wrap, align left, center or right, or place one letter in each cell.
  The preview uses dots for passwords in both the picture and the words. It ignores
  saved password pictures. This does not remove the password from the PDF.
- A combo box shows the selected label. A list shows the visible options. Check the
  shading in the drawing to see which options are selected. Check boxes and radio
  buttons use signs. A push button can show its caption.
- FreeText comments have word boxes. The preview reads simple paragraphs, line
  breaks, alignment, point size and text color. It uses one style for the comment.
  Popup comments follow the page text in annotation order. Each word shares the
  annotation box. Stamps and sticky notes without pictures use small signs.
- The screen view skips hidden and NoView annotations. The Print flag alone keeps
  an annotation visible. Highlights multiply the page color by the highlight color.
  Underlines, strikeouts, squiggles, shapes, ink and link borders can differ by viewer.

The preview compares decoded letters. It cannot verify lettering made of paths,
a custom button picture or which items a saved list highlights. Check the original
form for these cases and for text clipped by a small field. The preview does not run
scripts, calculate values or submit the form.
