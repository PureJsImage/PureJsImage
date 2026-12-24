# Fonts of a PDF page

Most PDFs carry the fonts they use. For the others, the renderer uses the fonts of your
computer, font files that you supply, or built-in letters. [Draw PDF pages](draw-pdf-pages.md)
shows how to open a page and check its notes.

## Use installed fonts in Node.js

The command `purejsimage` does this by itself. `--fonts DIR` searches that folder first, and
`--fonts none` keeps the built-in letters. In code, ask for it when you open the PDF.
The default of the library is the same picture on every computer.

```js
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('paper.pdf', { fonts: 'system' })
try {
  console.log((await paper.draw(1)).notes)
} finally {
  paper.close()
}
```

The search
includes user and system font folders on Linux, macOS and Windows. It reads
TrueType and OpenType files and collections. The first request for a missing
font builds a list of installed faces. Restart Node after installing fonts.

The reader checks names inside each file, then style, weight and width.
For Helvetica, Times and Courier it tries the named font, the matching Microsoft
family, Nimbus, Liberation, Arimo, Tinos or Cousine, TeX Gyre and DejaVu.
For Arial, Times New Roman and Courier New it tries Liberation before Nimbus.
Symbol and ZapfDingbats have their own encodings. The text keeps its PDF advances.

One note lists the faces used for each missing font. If a letter is missing,
the reader tries another face. If none works, it uses the built-in letters.
`Font Helvetica replaced` means the whole substitution used those letters.
A box can stand for an unknown character. Check the original before quoting it.

Each search checks up to 256 folders, 16,384 directory entries and 2,048 faces.
A collection contributes at most 32 faces. The outline reader takes up to
8 MiB of tables per face and tries up to 32 faces per page. Damaged or larger
fonts can be skipped. Browsers can use the font bytes you provide.

## Chinese, Japanese and Korean

Run the Node.js example above with a report that uses Japanese, Korean or Chinese.
If a font is missing, check the name in the drawing notes. Noto CJK has separate
faces for Japan (JP), Korea (KR), simplified Chinese (SC) and traditional Chinese (TC).
The system search reads the face names inside a collection. It reads large outline
tables in 16 KiB blocks and keeps up to 1 MiB of blocks per table. PDF widths and
vertical advances still determine the letter positions.

In a browser, supply a single TrueType or OpenType face under the font name from
the note. For example, use `{ fonts: { 'HeiseiMin-W3': fontBytes } }` with the
Japanese serif face. Keep the bytes unchanged. The reader accepts up to 32 MiB
for a supplied CJK face. A box means that the reader could not draw the letter.
Check strokes in older DFKai and MingLiU fonts in a PDF viewer. Their TrueType
instructions can move parts of a character.

The reader uses ToUnicode first. It can also read named Unicode maps and common
Japanese, Korean, GB and Big5 encodings. For Identity maps it knows common
Adobe Japan1, Korea1, GB1 and CNS1 characters and a small part of Adobe KR.
Rare characters, alternate forms and some vertical symbols can be missing.
A known word can still lack the glyph number needed for its width or outline.
Check both sets of notes. If the runtime lacks a legacy decoder or the reader
reports an unknown letter, export the file with ToUnicode and embedded fonts.

## Letters without a character map

Some PDFs do not say which letter a glyph is. `paper.text()` then asks the font, in this order:

| Source | Note |
| --- | --- |
| Glyph names or a Unicode map in the font | none |
| Codes of Symbol and Wingdings, such as a bullet or a check box | none |
| An empty glyph, which is a space | none |
| The order of the glyphs, which many programs keep when they copy a part of a font | `Letters of ABCDEF+Arial come from the glyph order of the font. Check a number in the drawing.` |
| The same outline in another font of the page | `Letters of ABCDEF+Arial come from equal letters in another font. Check a number in the drawing.` |

The shapes must agree with the order of the glyphs. A digit must also look more like itself
than like another digit. A letter that stays unknown is � in the text, with a note that
names the font. This happens when a program gives the glyphs new numbers, for example in the
order of their first use. Read these words in the drawing of `paper.draw(page)`.

## Read one string

This part is for work on the renderer. The font reader is internal and has no public import.

Run this from the repository root with Node.js 26. The example uses a PDF font dictionary
for Helvetica with no embedded font. It reads the letter A.

```sh
node --input-type=module <<'JS'
import { File } from './src/readers/pdf/file.ts'
import { openPageFont } from './src/pdf-pages/fonts/index.ts'

const file = new File(new Uint8Array())
const dict = new Map([
  ['Subtype', { name: 'Type1' }],
  ['BaseFont', { name: 'Helvetica' }],
])
const font = await openPageFont(file, dict)
const [a] = font.glyphs(Uint8Array.of(65))
console.log(a.text, a.width, font.substitute)
JS
```

The output is `A 0.667 Helvetica`. At a font size of 12 the advance is 8.004 before the
page applies spacing or a transform. The last value tells you that the shape came from
the built-in stroke alphabet. To supply your own font, pass a third argument such as
`{ fonts: { Helvetica: bytes } }` with the font file in a `Uint8Array`. Keep those bytes
unchanged while using the font.

## Use a font from a page

Pass the open PDF file and a resolved font dictionary from the page resources. Pass the
original bytes of a PDF string to `glyphs`. A code can take one to four bytes. Only code 32
in a single byte takes PDF word spacing.

- `width` is the advance in units of the font size. Vertical fonts also give an `origin`.
- `outline` holds points with y increasing upward. Repeated glyphs share an outline.
- A Type 3 glyph gives a `procedure` instead. Run its content with its matrix and resources.
- `text` uses the PDF's ToUnicode map when available. Glyph names can give a reading too.
  A missing value means the reader could not identify the characters.
- Check `font.substitute` after reading each string. A damaged glyph can first appear halfway
  through a page. Each affected glyph has an `issue` for a replacement or an uncertain mapping.
  A replacement box for an unidentified character also has `unknown` set.

Embedded Type 1, Type 1C, OpenType CFF, TrueType and CID fonts use their own outlines.
PDF widths take precedence. A missing font can use a caller's file by name or a common
alias such as Arial for Helvetica. The stroke alphabet covers Latin letters, accents,
digits, punctuation, Greek capitals and common symbols. Regular proportional digits have
curved outlines. Zero is narrower than capital O. Bold and fixed width digits keep the
stroke through zero. A box marks an unknown shape.

The substitute adds serifs for Times and other serif names, or when the font descriptor
sets the serif flag. The letters can differ from those in a viewer even when their
positions agree. Pass the original font bytes to check a layout closely.

Identity-H, Identity-V and embedded CMaps can use the character mappings above.
The reader also reports substitutions for damaged fonts it cannot repair.
It limits a string to 262,144 bytes and a font to 8,192 distinct codes and 450,000 cached
outline points. Split unusually large text runs or pages if a work limit is reached.
