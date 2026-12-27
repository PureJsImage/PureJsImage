# Draw a PDF page and read its words

## Quick Answer

Run these commands beside a PDF with at least three pages. This needs version 0.30.0 or newer.

```sh
npx purejsimage view paper.pdf --page 3
npx purejsimage text paper.pdf --page 3 --json
npx purejsimage view paper.pdf --page 3 --zoom 80,90,200,85
```

Open the picture named in the first reply. **Check the notes before quoting a number or a form value.**
The second command gives words and boxes. Leave out `--json` to print lines of text.
The third draws a detail starting 80 pixels from the left and 90 from the top.
Use a word box from the second reply to choose your own detail.

For a page with text or drawings the commands choose the largest size that the default model
gets without a resize: 952 pixels wide for US Letter, 924 for A4 and 1,456 for a 16:9 slide.
Boxes and `--zoom` use this size, and `fileSize` states it. A small zoom draws the page
again at a larger scale. Note boxes are pixels of the picture you get.
A [scan or figure](pdf.md) keeps its original pixels. Choose a figure with `--dataset`.

## Write a page to a file

Save this as `page.mjs` and run `node page.mjs` in Node.js 22 or later.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('paper.pdf')
try {
  const page = await paper.draw(3, { width: 952 })
  console.log(page.notes)
  await writeFile('page-3.png', (await convert(page, { format: 'png' })).bytes)
} finally {
  paper.close()
}
```

For a server without Node.js, see [how to draw a page in a Cloudflare Worker](cloudflare-pdf-page.md).

In a browser pass a File, Blob, bytes or an ImageSource and import `convert` from
`purejsimage/browser`. Only the separate `purejsimage/pdf-pages` import loads the renderer.
In a one-file browser build, `openPdfPages` took 413 kB minified or 159 kB gzip.
Including `convert` and all its optional chunks brought the totals to 4.77 MB and 1.67 MB.
See the [measurements](architecture/pdf-pages.md#milestones).

The reader loads the PDF once. `paper.pages` lists page numbers starting at 1,
clockwise rotation and the size in points after cropping and rotation.
By default one point becomes one pixel.

Pass the same page to `openView(page)`, `openImage(page).look()`, `locate(part, { in: page })`
or `openImage(a).compare({ with: page })`. The tools read RGB bands from the requested area.
You can close the document after drawing and still read the page.

## Choose an area

Give `draw` one of `width`, `height` or `scale`. The other side rounds up. To read a detail,
add `region: { x: 100, y: 200, width: 300, height: 150 }`. All four numbers are whole pixels
of the scaled page, measured from the upper left. The background defaults to white.
Use `background: [240, 240, 240]` for light gray.

The dataset starts at the upper left of the chosen region. You can pass `x`, `y`, `width`
and `height` to `readPlane` for a smaller area. The reader reuses a band after you release it.
Copy any bytes you need to keep first.

Pass an abort signal as `signal` when opening, drawing or reading. Use `limits.maxInputBytes`
when opening. Split files over 256 MiB. Set `limits.maxPixels` and `limits.maxDecodedBytes` for the output region.
`limits.maxWorkingBytes` sets a budget for paths, font data, picture samples and bands. The default is 128 MiB.
`limits.maxPageSteps` stops a page that needs too much work. See [large maps](#large-maps).
Small letters can share up to 4 MiB of masks per page. Type 3 letters reuse the instructions
in the file and draw them again with the current position, color and clip.
The PDF object cache, decoder scratch space and buffers kept by the caller cost extra.

## Check what changed

Each drawing note gives a kind, a count and a box in pixels. The box covers all
occurrences in the returned picture. Both note boxes and word boxes start at the
upper left of that picture and stop at its edges. For a region, add its x and y
to get full page coordinates.
For an unknown operator it can cover the entire clip or page.
A note inside a repeating pattern covers the requested region. Its count applies
to one cell, even when the drawing repeats that cell many times.

For example, `Font Helvetica replaced` counts the glyphs drawn with the built-in alphabet
in the requested area. Spaces with no ink do not count. The reader uses the widths in the PDF
when available. A box in a word marks a shape it could not find. Check the original before
quoting that word. If the reader cannot identify any visible letters, the draw can fail.
Try saving the PDF with embedded fonts and character maps.

The commands use the [fonts of your computer](pdf-page-fonts.md#use-installed-fonts-in-nodejs) for a PDF
without its own. `--fonts DIR` looks in that folder first, and `--fonts none` turns this off.
In Node.js code, ask for it with `openPdfPages('paper.pdf', { fonts: 'system' })`. Without it the
library draws the same picture on every computer, with built-in letters. In a browser,
supply the bytes with `openPdfPages(bytes, { fonts: { Helvetica: fontBytes } })`.
A note such as `Helvetica drawn with Liberation Sans` names the font that was used.

If a form, annotation, shading, pattern or font is damaged, the renderer can skip it and
draw the rest. Check the box in a PDF viewer before using the result. A note can cover
the whole page when the file gives no bounds. A page with only unreadable content
can still fail. Cancellation and work limits stop the draw.

Six more notes name damage:

- `Damaged or unknown color profile replaced. Check the colors.` The renderer uses the alternate color
  space of the file. Without one it uses gray, RGB or CMYK by the number of channels.
- `Damaged data. The part after the damage is missing or wrong.` A compressed picture or drawing breaks off.
  The renderer keeps what comes before the damage and leaves missing picture rows white. The missing
  part of a stencil is not painted.
- `Incomplete PDF content. Check the page.` A drawing command makes no sense, or its settings are
  missing in the file. The renderer passes over it and draws the rest.
- `Text without a font skipped. Check the drawing.` The file shows words without choosing a font.
- `The contents of this page are missing in the file. Look for another copy.` The drawing
  commands of the page are not in the file, so it can only show its annotations.
- `Damaged JPEG data repaired. Check the picture.` The JPEG has wrong restart markers or extra rows at the end.

For a form, [check the field value and its saved picture](#read-a-filled-form-or-a-comment).

## Colors, patterns and transparency

The renderer draws all seven PDF shading types. A shading can fill a path as a pattern.
It can also cover the current clip with `sh`. The renderer uses the background color of a
shading pattern. PDF ignores that color for `sh`. Mesh patches use small triangles, so a
curved edge can differ from a viewer at high zoom. Sampled functions use linear
interpolation. Cubic sampled functions are unsupported.

A tiling pattern can carry its own colors or take the fill or stroke color. Small cells
repeat from a saved sample. Large cells draw only where they meet a band. Fine stripes
can look different in two viewers because they round the spacing differently.

The renderer blends in RGB. It draws all 16 standard blend modes, isolated and knockout
groups, alpha and luminosity masks, and saved annotation appearances. When a highlight
has only corners, the renderer draws straight edges and adds a note. Groups share the
band budget. More nesting leaves room for fewer rows.

Separation and DeviceN colors use their tint functions. Overprint follows the default
RGB screen preview in Poppler. Turning on overprint alone adds no note. For a print proof,
check the separate inks in a viewer with overprint simulation. CMYK blending can give
different colors. The renderer flags DeviceCMYK groups in `notes`.

## Large maps

The renderer can read a large map one content stream at a time. It can replace several
short lines with one segment when the intermediate points stay within an eighth of
a pixel. Check the map at a larger scale if a note mentions dense paths.

A large spot color JPEG can be read at a reduced size. The renderer reads the rows of
a compressed gray mask separately. This avoids keeping a second full size picture.
For pictures above 24 million pixels, draw at most half of the source width and height. A page
scanned at 600 dpi in gray or RGB then gives a drawing with 300 dpi. This works for JPEG and Flate
with 8 bits and without a mask, when the drawing has at most 10 million pixels. For other supported
8-bit images, such as CMYK, draw at most a quarter. The upper limit is 160 million pixels. JPEG 2000
pictures of this size are left out, with a note. A scan with one bit per pixel can have 36 million
pixels as JBIG2.

Each draw can use 600 million drawing steps. A step is a small piece of work, such as one pixel of
a transparent layer. The limit stops a hostile file and lets dense maps through. Such a file usually
stops after 3 to 20 seconds. With many layers of blended pictures it can take 40 seconds or more.
When a page reaches the limit, the error names it. Try a smaller region or scale first. A smaller
region still needs all the instructions of the page. For a file you trust, raise the limits:

```js
import { openPdfPages } from 'purejsimage/pdf-pages'

const limits = { maxPageSteps: 2_000_000_000, maxWorkingBytes: 512 * 1024 * 1024 }
const paper = await openPdfPages('map.pdf', { limits })
```

In a shell, put them in a JSON file and add `--limits limits.json`:

```json
{ "maxPageSteps": 2000000000, "maxWorkingBytes": 536870912 }
```

## Find a word and draw its surroundings

Call `await paper.text(3, { width: 952 })` before closing the PDF. This reads words
without decoding pictures or painting the page. To draw a word at three times the
size, multiply the page width and all four numbers in its box by three. For example,
for a box of `[80, 90, 200, 85]` use
`await paper.draw(3, { width: 2856, region: { x: 240, y: 270, width: 600, height: 255 } })`.
Check `notes` on both results. Text notes are strings.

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
Equations from Word can hold italic letters such as `𝑐𝑜𝑎𝑙`. Search
`word.normalize('NFKC')` to find `coal` in them.

For a search across a hyphenated line break, try both the printed form and
`last.slice(0, -1) + first` when the last word ends in `-` and the next line starts
with a letter. Keep both boxes. Check that the lines belong to the same paragraph.
The hyphen in a name or a part number can be part of the spelling.

For Chinese, Japanese and Korean, a word is a run between gaps, including punctuation
and Latin letters that touch the run. Search inside a run with
`lines.flat().filter(([word]) => word.includes('東京'))` and use its box to zoom.
Vertical columns read from right to left, with [font choices and missing letters](pdf-page-fonts.md#chinese-japanese-and-korean)
listed in the notes.

Hebrew and Arabic letters follow their positions from right to left. Search in
typing order with `word.includes('العربية')` to allow for a trailing comma.
Arabic presentation forms become ordinary letters.
Digits and Latin text keep their left to right order. Check mixed lines and
punctuation against the page. A replacement supplied by the PDF in ActualText
takes precedence. Its words share the available space by character count on a
horizontal line. Cropping keeps each word at its original position on that line.
For other angles the words can share one box. When ActualText covers several lines,
the words share a box and a note asks you to check the full drawing. A crop can
include words from another line in the same span.

Invisible scan text counts. Unknown letters appear as � with a count and font in
`notes`. A note also names the words that a clip can hide in part. Missing character maps
and unusual sizes give notes too. Some fonts [do not name their letters](pdf-page-fonts.md#letters-without-a-character-map).
An empty `lines` array means the area has no readable text. For a scan without a text layer pass a function in `words`. [Read a scan](scans.md) shows how.

## Read a table

Start with `paper.text(page)`. Check `notes` before quoting a number. Invisible
text can come from OCR and can have a different decimal point or sign from the scan.
Compare the word box with the same region of `paper.draw(page)`.

This prints the rows of a table with the amounts right of x = 640. Find that position in the
heading: `npx purejsimage text report.pdf --page 3 --json` shows the box of each word and the
`width` of the page that the boxes refer to. Ask for the same width in your code.

```js
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('report.pdf')
try {
  const { lines, notes } = await paper.text(3, { width: 952 })
  console.log(notes)
  for (const line of lines) {
    const label = line.filter(([, x]) => x < 640).map(([word]) => word)
    const amount = line.filter(([, x]) => x >= 640).map(([word]) => word)
    console.log(label.join(' '), '|', amount.join(' '))
  }
} finally {
  paper.close()
}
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
separate picture of that field. When there is no picture, the value is drawn.
When the form requests new pictures with `NeedAppearances`, the renderer keeps a picture
whose text matches and replaces one whose text differs. Otherwise it keeps the saved
picture. A note says which version it used when they differ. A single note counts the
fields drawn from values and gives their combined box. Font and size can vary by viewer.

This prints the words of a form, with the values of its fields, and says how the fields were drawn.

```sh
npx purejsimage text form.pdf --page 1
npx purejsimage view form.pdf --page 1
```

In code, `paper.text(1)` has the words with their boxes and `paper.draw(1)` has the `notes`.

- Text fields can wrap, align left, center or right, or place one letter in each cell.
  The renderer uses dots for passwords in both the picture and the words. It ignores
  saved password pictures. This does not remove the password from the PDF.
- A combo box shows the selected label. A list shows the visible options. Check the
  shading in the drawing to see which options are selected. Check boxes and radio
  buttons use signs. A push button can show its caption.
- FreeText comments have word boxes. The renderer reads simple paragraphs, line
  breaks, alignment, point size and text color. It uses one style for the comment.
  Popup comments follow the page text in annotation order. Each word shares the
  annotation box. Stamps and sticky notes without pictures use small signs.
- The screen view skips hidden and NoView annotations. The Print flag alone keeps
  an annotation visible. Highlights multiply the page color by the highlight color.
  Underlines, strikeouts, squiggles, shapes, ink and link borders can differ by viewer.

The renderer compares decoded letters. It cannot verify lettering made of paths,
a custom button picture or which items a saved list highlights. Check the original
form for these cases and for text clipped by a small field. It does not run
scripts, calculate values or submit the form.
