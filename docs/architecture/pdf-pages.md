# Draw a complete PDF page

Status: approved on 23 December 2026, started on the branch `pdf-pages`. It is not part of the next release unless the
maintainer decides so. The branch starts from `inprogress-30`.

## Summary

PureJsImage reads the figures and the scanned pages of a PDF. A page with text or drawings ends in
"Rendering this page needs a PDF program." This is the largest gap for coding agents: most PDF files are reports, papers,
invoices and forms, and an agent wants to look at page 3.

The goal is one call that draws any page as a picture, in Node.js and in browsers, without a PDF program:

```js
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('paper.pdf')
const { image, notes } = await paper.draw(3, { width: 1200 })
await image.png().toFile('page-3.png')
console.log(notes) // what could not be drawn exactly, or an empty list
```

The code is a separate import. An app that does not use it carries no byte of it. Whether the short functions (`view`,
`convert`, `openImage`) load it when they meet such a page is a decision for the maintainer at the end, with measured
sizes (milestone 5).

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

function openPageFont(file: File, font: Dict, options: PageFontOptions): Promise<PageFont>
```

**Drawing** (`src/pdf-pages/`): the content stream with all operators, graphics state, paths, clips, strokes, pictures,
forms, patterns, shadings, transparency, annotations with an appearance. It makes a list of things to draw, and then draws
the page in bands from top to bottom. A band holds at most 4 MiB. A picture on the page is decoded once at the smallest
size that is large enough. A group with transparency gets its own buffer, only as large as its box within the band.

**Fonts** (`src/pdf-pages/fonts/`): Type 1 with its encrypted part, Type 1C, TrueType, CID fonts of both kinds, Type 3,
encodings, `Differences`, CMaps with `cidrange` and `bfrange`, `ToUnicode`, the metrics of the 14 standard fonts.

**A font that the file does not contain.** The package has no foreign font, and a font of the computer would give another
picture on each machine. So there is a plain alphabet of our own, drawn as strokes with a given weight, for Latin with
accents, digits, punctuation, Greek capitals and the usual symbols. Each letter is scaled to the width that the PDF states,
so each word is where it belongs. It is readable and it looks plain. `notes` names the font. A caller can give real fonts
with `fonts: { Helvetica: bytes }`.

## Memory and speed

Part 1a returns a `ScientificDataset` as `dataset`, with `width`, `height` and `notes`. A dataset
already supports arbitrary region reads and released RGB bands. It can feed the scientific tools
without a page bitmap or a new engine input. The Image example above remains the proposed public
interface. See [the source example](../draw-pdf-pages.md) for the current call.

The display list owns transformed paths and decoded picture samples. A read keeps an RGB band,
one coverage mask and one clip mask. Their combined size stays below 4 MiB. Edge lists, the active
edges, row scratch and picture decoders cost extra. Releasing each band lets the reader reuse its
bytes. A caller that keeps all bands pays for the entire output.

- A page of 1,200 x 1,600 pixels with text takes less than 60 MB above the PDF file itself, and less than one second in
  Node.js on this machine. A page of 5,000 x 7,000 pixels takes the same memory within 10 MB plus its output.
- Glyph masks are kept for the page by font, glyph, size and quarter pixel, with a limit.
- Inner loops work on typed arrays, one function for each kind of paint.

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
- **The four large CMap collections** for fonts that are not in the file take more space than all other code. They stay out.
  Files with their own fonts and an `Identity` CMap work. Others get a note.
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
- [ ] 1a Check the additional open pages when available. The open folder was empty on 23 December.
- [x] 1b [Fonts](../pdf-page-fonts.md). Compared 395 distinct programs with unhinted FreeType. All 314,285 glyph slots
  agreed within 0.001 em per coordinate. Advances agreed to floating-point precision. Page drawing is part 2.
- [ ] 2 Complete pages
- [x] 3 Drawing tests for shading types 1 through 7, tiling patterns, transparency and inks.
  At 1,200 pixels across, 25 of 29 generated pages passed against Poppler and 27 against
  Ghostscript. Each page passed against at least one. Poppler timed out on the tiny grid.
  Run `PAINT=1 node benchmark/pdf-pages/compare.ts OUT`. Add `GS=1` for Ghostscript.
- [x] 3 Measure drawing outside text on the first three available pages of 77 open files.
  With `MASK_TEXT=1 COUNT=3`, 137 of 154 passed against Poppler, up from 117. The mask
  covers temporary letters and Poppler word boxes with a four-pixel margin. This test
  cannot check letters or the drawings behind them.
- [ ] 3 Check complete pages against the 97% target on the held set after fonts land.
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
- [ ] 4 Reach 99% on the held set. The open result is below the goal. Check math symbols,
  OCR word breaks, small boxes and rotated labels. Poppler can give control characters
  for printed symbols. Check those against the drawing.
- [ ] 5 Decision about the short functions
