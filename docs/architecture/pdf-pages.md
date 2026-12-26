# Draw a complete PDF page

Status: approved on 23 December 2026 and merged into `inprogress-30`. It ships in 0.30.0 by decision of the maintainer.
Milestone 5, the public import and the command, is the last part.

## Summary

Use `purejsimage view paper.pdf --page 3` to look at a page. In code import the renderer
separately. This keeps it out of every application that only reads pictures and scans.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('paper.pdf')
const page = await paper.draw(3, { width: 952 })
paper.close()
console.log(page.notes)
await writeFile('page-3.png', (await convert(page, { format: 'png' })).bytes)
```

Browsers can use the same renderer with a File, Blob or bytes.

## What a wrong page costs

A missing word or a wrong number on a drawn page is worse than no page, because the reader cannot see that something is
missing. So the rules are:

1. Nothing is left out in silence. Each thing that is not drawn, or drawn with a substitute, gives one line in `notes`
   with its kind, how often it occurs and the box where it is.
2. If the text of a page cannot be drawn at all, `draw` fails with a clear error.
3. Each release number about quality comes from the comparison with other programs, on files that the code was not tuned on.

## What exists already

| Part | Where | Use |
| --- | --- | --- |
| Objects, tables, encryption, filters, damaged files | `src/readers/pdf/{syntax,file,filters,security}.ts` | As it is |
| Pages, inherited resources, a first pass over the content for figures | `src/readers/pdf/pages.ts` | The lexer. The pass itself stays as it is, it answers other questions |
| Colors and pictures: JPEG, JPEG 2000, JBIG2, CCITT, masks | `src/readers/pdf/{colors,pixels,rows,reduced}.ts` | As it is, for each picture on the page |
| TrueType and CFF outlines, WOFF | `src/text/{tables,outlines,cff-data,type2}.ts` | The outline code. Fonts in a PDF often lack tables that `loadFont` asks for |
| Filled shapes with smooth edges | `src/text/raster.ts` | For glyphs. A map with 100,000 lines needs something faster |
| Strokes, dashes, joins | `src/svg/stroke.ts` | Shared, without the SVG texts in its errors |
| Gradients, clips, blend | `src/svg/{gradients,layers}.ts`, `src/gradient.ts` | Where it fits |

Code that both sides use moves to a shared folder. `purejsimage/svg` and `purejsimage/text` may not change their output or
grow by more than 200 bytes.

## Parts

Two parts can be built at the same time. They meet at one interface.

```ts
/** One font of the page's resources. */
interface PageFont {
  /** The glyphs of one shown string, in order. */
  glyphs(text: Uint8Array): readonly PageGlyph[]
  /** Set when the file does not contain the font, or when it is damaged. */
  readonly substitute?: string
  /** Set for vertical writing. */
  readonly vertical?: boolean
}

interface PageGlyph {
  /** The character code in the string, and how many bytes it takes. Word spacing applies to the single byte 32. */
  readonly code: number
  readonly bytes: number
  /** A replacement or uncertain character mapping. */
  readonly issue?: string
  readonly unknown?: boolean
  /** The advance in text units, where 1 is the font size. */
  readonly width: number
  /** Where vertical writing starts. */
  readonly origin?: readonly [x: number, y: number]
  /** The characters it stands for, if the file says so. */
  readonly text?: string
  /** The shape in text units, y up. A Type 3 glyph has a content stream instead. */
  readonly outline?: Outline
  readonly procedure?: Type3Procedure
}

function openPageFont(file: File, font: Dict, options?: PageFontOptions, room?: Room): Promise<PageFont>
```

**Drawing** (`src/pdf-pages/`): the content stream with all operators, graphics state, paths, clips, strokes, pictures,
forms, patterns, shadings, transparency, annotations with an appearance. It makes a list of things to draw, and then draws
the page in bands from top to bottom. A band holds at most 4 MiB. A picture on the page is decoded once at the smallest
size that is large enough. See [the place of a picture](#the-place-of-a-picture). A group with transparency gets its own buffer, only as large as its box within the band.

**Fonts** (`src/pdf-pages/fonts/`): Type 1 with its encrypted part, Type 1C, TrueType, CID fonts of both kinds, Type 3,
encodings, `Differences`, CMaps with `cidrange` and `bfrange`, `ToUnicode`, the metrics of the 14 standard fonts.

**A font that the file does not contain.** The package has no foreign font, and a font of the computer would give another
picture on each machine. So there is a plain alphabet of our own, drawn as strokes with a given weight, for Latin with
accents, digits, punctuation, Greek capitals and the usual symbols. Each letter is scaled to the width that the PDF states,
so each word is where it belongs. It is readable and it looks plain. `notes` names the font. A caller can give real fonts
with `fonts: { Helvetica: bytes }`.

## Input for the short functions

Keep the result of `draw` together. A caller should be able to check its notes once and
use its RGB bands in several places. These calls use the same drawing.

```js
const page = await paper.draw(3, { width: 1200 })
console.log(page.notes)
const image = openImage(page)
const png = await convert(page, { format: 'png' })
const changes = await image.compare({ with: previousPage }).table()
const view = await openView(page)
```

Use one adapter in the portable opening code for a result with `dataset`, `width`,
`height` and `notes`. Check the descriptor and dimensions. Present the dataset as
one already selected RGB picture through the session shared by `RunInput` and
`OpenInput`. Use the existing scientific region reader and release each band.
Keep the limits, cancellation and usage meter on the session. Carry the notes into
the inspection warnings and keep the dataset out of saved program JSON. Closing a
view releases its cache. The drawn page remains usable after the PDF closes.

This needs no intermediate PNG or whole page buffer. The adapter can use dataset
types alone, so opening an ordinary picture will not import the PDF renderer.
Only the command and the website choose to draw a PDF automatically.

## Memory and speed

Part 1a returns a `ScientificDataset` as `dataset`, with `width`, `height` and `notes`. A dataset
already supports arbitrary region reads and released RGB bands. It can feed the scientific tools
without a page bitmap or a new engine input. See [the guide](../draw-pdf-pages.md) for examples.

The display list owns transformed paths and decoded picture samples. A read keeps an RGB band,
one coverage mask and one clip mask. Their combined size stays below 4 MiB. Edge lists, the active
edges, row scratch and picture decoders cost extra. Releasing each band lets the reader reuse its
bytes. A caller that keeps all bands pays for the entire output.

- A page of 1,200 x 1,600 pixels with text takes less than 60 MB above the PDF file itself, and less than one second in
  Node.js on this machine. A page of 5,000 x 7,000 pixels takes the same memory within 10 MB plus its output.
- Small filled glyphs share masks up to 128 by 128 pixels, with a 4 MiB budget per page.
  The key includes the outline, transform and horizontal position within a pixel.
  Strokes and clipping paths keep the original coordinates. A Type 3 glyph reuses parsed
  instructions. Each use pays for all the operands, including those inside arrays.
- Inner loops work on typed arrays, one function for each kind of paint.

## The place of a picture

The matrix of a picture says where each sample lies. We draw it there, to a small part of a pixel, in any orientation:

- **Smaller**: a pixel shows the mean of the samples under it. A sample on the edge of a pixel counts for both pixels, with
  its part in each. The samples of a reduced JPEG are means of squares. Those of JPEG 2000 lie at the corner of a square, so
  their grid begins (1 - 1 / scale) / 2 of a sample later.
- **Larger**: a pixel mixes the four samples whose centers are nearest. From four pixels for a sample on, it shows the one
  sample under its center.
- **Tilted**: a pixel shows the nearest cell of a copy of about the size on the page.

A picture can end within a pixel. Its samples stay where they are, and this rule decides which pixels it covers:

| Picture | Covers |
| --- | --- |
| Photo or scan | Each pixel that it touches by more than 1/16. So strips of one scan meet without a gap |
| Stencil, which paints one color through a mask | Each pixel whose center it reaches. Ghostscript does the same |
| Stencil with an ink that one can see through | The same, and two strips with a common edge never cover the same pixel |
| Letter of a scanned font | Its exact rectangle, with part of the ink at the edges, like the outline of a letter |

A rectangular clip around an upright picture follows the rule of the picture, because many programs clip each strip.
Two strips with a gap below 1/64 pixel touch. The last pixel of a page that ends within it counts as covered.

Small pictures, such as letters and map signs, keep one copy with four samples for each pixel. Each place takes the mean
from it, so a picture that occurs a thousand times is read once. A picture of more than 4 million samples that occurs again
at another part of a pixel is not read again. Its cells are mixed instead.

Until 0.31 we drew photos as Poppler does: with one cell more than the picture has pixels, cells that began at a whole
sample, and larger pictures that began at the center of the first sample. A least squares fit against the stored
photo of a catalog page gives these shifts in pixels (photo of 640 x 480 samples on 460 x 345 pixels, 2026-12-26):

| Drawing | Right | Down | Mean difference of 255 |
| --- | ---: | ---: | ---: |
| Before, and Poppler | 0.97 | 0.79 | 3.9 |
| Before, stored and drawn mirrored | -0.36 | 0.80 | 2.8 |
| Ghostscript, both | 0.00 | 0.00 | 0.3 |
| Now, both | 0.00 | 0.00 | 0.2 |

`tests/pdf-picture-place.test.ts` calculates the right pixels from known samples. A comparison with Poppler now fails for some pages
with photos. Check such a page against Ghostscript with `-dInterpolateControl=1`, or against the samples.

## Milestones

| | What | Done when |
| --- | --- | --- |
| 1a | Drawing without text: paths, clips, strokes, pictures, forms, plain colors, bands | Pages of the test set without text equal Poppler within the limits below |
| 1b | Fonts: every font type above, on its own test files | Each glyph of 50 fonts has the same outline as in FreeType within 1/500 of the font size, each advance is equal |
| 2 | Both together, notes, the command `purejsimage-pdf` or an option of the present command | 90% of the held-back pages are within the limits, and every other page has a note that tells why |
| 3 | Shadings of all seven types, tiling patterns, blend modes, groups, soft masks, overprint as a note | 97% of the held-back pages are within the limits |
| 4 | Text with its places: `paper.text(3)` gives words with boxes in the pixels of the drawn page | 99% of the words of the held-back pages equal `pdftotext -bbox` |
| 5 | The short functions: sizes measured, decision of the maintainer | An agent looks at a page of a report with one call |

The limits: at 1,200 pixels width, after a blur of one pixel in both pictures, at most 0.5% of the pixels differ by more than
48 of 255, no block of 16 x 16 pixels has a mean difference above 40, and no word is missing. The last point is checked with
the boxes of `pdftotext -bbox`: each box that has ink in Poppler has ink in ours.

Test pages: the public files in the test folder now, and at least 200 more pages from documents with an open license, from
many producers (TeX, Word, LibreOffice, InDesign, Chrome, Cairo, Ghostscript, iText). Half of them are held back. Their
results count, and nobody looks at them while the code is written.

Damaged files: 2,000 seeded changes of the content streams and fonts. Each ends in a picture, an `ImageError` or a note,
within the time and memory limits.

## Risks

- **Fonts are the largest part.** Files break the rules of every font format. The other programs have twenty years of
  special cases. The test set decides which of them we need.
- **Size.** The aim is less than 60 kB gzip for everything on top of the PDF reader. If it gets larger, the shadings and the
  CMaps for Chinese, Japanese and Korean become parts that load when a page needs them.
- **The four large CMap collections** for fonts that are not in the file take more space than all other code. They stay
  out. Part 6 replaces them with a few ranges.
- **Hostile files.** A small content stream can ask for a lot of work: a pattern in a pattern in a form that is drawn 10,000
  times. Each level spends from one budget, as in the present reader.

## Left out

Forms that are filled in, scripts, layers that can be switched, 3D, sound, printing marks, and color separation. Optional
content follows the default state of the file.

## Progress

- [x] Design and interface
- [x] 1a Drawing without text on the measured sample. At 1,200 pixels across, all 18 generated
  pages and 34 real pages without visible text passed. The sample used the first three pages
  where available from each of 27 files. The other 35 pages had visible text. All 35 failed
  with the temporary boxes. The 2,000 damaged content streams completed within the test limit.
- [x] 1a Include the additional open files in the complete page check below.
- [x] 1b [Fonts](../pdf-page-fonts.md). Compared 395 distinct programs with unhinted FreeType. All 314,285 glyph slots
  agreed within 0.001 em per coordinate. Advances agreed to floating-point precision. Page drawing is part 2.
- [x] 2 Check the open sample before adding paint. At 1,200 pixels across, 614 of 701 pages
  from 77 files passed, counting up to 40 pages per file. All 85 drawings outside the limits
  had notes. Two maps exceeded the stream or picture limit. All 201,444 scored word boxes
  with ink in Poppler had ink here. Other ink can hide missing form values.
- [x] 2 Check text speed and memory. In three fresh Node 26 processes per case, the median
  was 55 ms for 1,728 painted letters and 66 ms for 10,000 digits at 1,200 by 1,600.
  Peak RSS rose by at most 11.1 MB and 23.5 MB respectively. The 5,000 by 7,000 version
  of the first page used at most 12.1 MB extra when each band was released.
- [x] 2 Complete pages. The command is part of milestone 5. Before adding paint,
  the renderer added 37,561 gzip bytes to the reader, above the 35 kB aim.
- [x] 2 and 3 Size of the finished import, measured on 23 December 2026 with esbuild. An app that splits files loads 90.5 kB gzip
  before its first page, 35.4 kB more than the PDF reader alone. Shadings, layers, East Asian fonts, signed marks and the search
  for words are parts that load when a page needs them. In one file, everything together adds 67.4 kB to the reader. This is over
  the aim of 60 kB, so those parts were split off as planned.
- [x] 3 Drawing tests for shading types 1 through 7, tiling patterns, transparency and inks.
  At 1,200 pixels across, 26 of 29 generated pages passed against Poppler and 27 against
  Ghostscript. Each page passed against at least one. Poppler timed out on the tiny grid.
  Run `PAINT=1 node benchmark/pdf-pages/compare.ts OUT`. Add `GS=1` for Ghostscript.
- [x] 2 and 3 Compare complete pages with text and paint. The default passed on 641 of 701
  open pages from 77 documents. Of 510 pages without a replacement font, 508 passed.
  Of 191 pages with a replacement, 133 passed by default and 189 with local fonts.
  Supplying the same font files as Poppler raised the total to 697 of 701.
  All 204,906 word boxes with ink in Poppler had ink in both runs. Four pages still
  differed with supplied fonts. Two had form fields, one had a negative dash phase
  and one had shading edge differences. Each had notes. The default result of 91.44%
  falls short of 97%. The combined preview adds 53,158 gzip bytes to the reader.
  Run `COUNT=40 NOTES=1 node benchmark/pdf-pages/compare.ts OUT FILE.pdf` on each file.
  Add `SUBSTITUTES=1` for the placement check with the local fonts from `pdffonts -subst`.
- [x] 3 Measure the combined preview in fresh Node 26 processes. The median of three
  runs was 67 ms for the same 1,728 letters and 78 ms for 10,000 digits. Peak RSS
  rose by at most 11.4 MB and 24.7 MB. The larger page took 309 ms and at most
  11.3 MB extra. The two large maps now draw and pass at 1,200 pixels across.
- [x] 3 Check complete pages on the held set, up to 14 pages from each of 49 documents, 187 pages. Of the 166 pages
  with all their fonts, 162 pass (97.6%), and no word is missing. The first run had 160. It found three defects, now
  fixed, so this set is no longer unseen for them: the stroke color and the missing widths of Type 3 glyphs, and a page
  of 20 MB of drawing commands in small compressed parts. The four others have no note: a map and two charts with thin
  lines (at most 0.7% of the pixels), and a page of patterns whose lines Poppler draws from a smaller copy (13%).
- [x] 3 The 21 pages with a replaced font. The command uses the fonts of the computer now: 187 of 192 such pages of the open
  set pass (134 with built-in letters) and 8 of 21 of the held set (2 before). Of the 13 others, four show form fields that
  each program draws with its own sizes and borders, four come from one paper whose embedded fonts lack letters, two use
  the color burn blend mode (ours equals Ghostscript there), and three are a page of standard fonts, a dash at a corner and
  a Japanese page in another typeface. Each has a note with the place. The check found that ticked boxes in forms showed a
  `3`: many forms name a Latin encoding for ZapfDingbats. Fixed, in the picture and in the text.
  All 187 held pages together: 170 pass (164 before).
- [x] 4 Measure [text with places](../draw-pdf-pages.md#find-a-word-and-draw-its-surroundings)
  on all 1,388 pages of 77 open files. At one pixel per point, 412,970 of 427,532 words
  matched Poppler with the same crop and at least 0.5 intersection over union. That is
  96.59%, down from 97.63%. The reader now joins touching superscripts and subscripts
  and reads Arabic and Hebrew by position. Poppler can split these words or reverse them.
  The count includes 2,539 missed words on a map over the stream limit.
  Of 426,195 neighboring pairs, 380,253 stayed together in order. Among the 405,482
  pairs with both words matched in both runs, this rose from 93.56% to 93.78%.
  After the first page the median was 9.0 ms overall and 17.5 ms on 11 papers.
  Text added 6,145 bytes gzip across browser chunks.
- [x] 4 Repeat the word check after the work on signs, accents, table rows and small capitals: 98.05% of 427,532 open words
  match (97.00% before with the same rule). In 3,249 of the 8,316 others Poppler returns control characters for signs that
  the page shows. In 15 tables, 292 of 300 cells were right; the eight others were in one scanned table.
- [x] 4 The held set: 96.9% of 93,040 words of 49 files match (95.7% before part 6). The goal of 99% was set against
  Poppler and is not reached. The largest groups left are small capitals, which Poppler splits (`S PLINTER`), letters on
  curved map labels, Hebrew and Arabic letters that it returns one by one, and one Judeo-Arabic font without a map, which
  has a note.
- [x] 6 Chinese, Japanese and Korean pages without a character map or without their fonts. The encodings that Node and every
  browser know (`TextDecoder`) follow the order of the Adobe character collections, so a few ranges replace the large
  tables. Against Poppler 7,256 characters of Japan1, 16,989 of Korea1, 8,880 of GB1 and 13,772 of CNS1 are right and none
  is wrong. Rare Chinese characters, Japanese variants and most of the newer KR collection are missing and give a note.
  The code adds about 5 kB gzip and loads only for such fonts. On 20 files that the writer never saw, up to 14 pages
  each, 115 of 155 pages pass. These files showed two defects, which are fixed: a sans face for SimSun, and dashes that
  were not turned in vertical text. Of the 40 others, 11 are in a report where we replace Comic Sans with an upright face
  and Poppler with an italic one, and 9 in a gazette whose headings are a little bolder in Poppler. In the 16 files
  with horizontal text 93.9% of 14,709 words are the same. The other four cannot be compared this way: Poppler returns
  vertical text letter by letter, and we return the lines in reading order.
- [x] 6 Fixes from the new files. In vertical text with a replacement font, dashes, dotted leaders and wave dashes were
  not turned. Each clip was computed over the whole width of the page, so a Japanese report and a USGS page exceeded the
  work limit: 2,047 million steps are now 11 million, with the same pixels. Painted paths kept their share of the memory
  limit, so a map with a dot for every well could not be drawn. All 1,064 pages of 38 public reports draw now.
- [x] 4 A review of words and fonts by another model found seven defects. Three gave a wrong number without a note: digits
  in very narrow text (`11000.00` became `100.0`), a character map that disagrees with the printed digits, and a crop of
  replacement text over several lines. All have tests.
- [x] 5 Use a separate [page import](../draw-pdf-pages.md). The command draws pages
  with text and keeps original scan pixels. A packed browser bundle of `openPdfPages`
  took 378,937 bytes minified and 144,703 bytes gzip. With `convert` and all its
  dynamic imports in one file it took 4,772,739 and 1,669,025 bytes.
  On page 3 of arXiv 1907.10121 the command took a median 1.83 seconds across five
  fresh processes, with peak RSS up to 148.3 MiB. The command and the Node example
  gave identical RGB pixels at 952 by 1,232. Of 689 words from Poppler, 663 matched
  the text and overlapped by at least half the union of the boxes. All word boxes
  with ink below 180 out of 255 in Poppler had ink here too.
