# Read the fonts of a PDF page

The page renderer can read a string of PDF character codes and get a shape and an advance
for each glyph. This part is available in the source checkout only. It has no npm export yet.

## Try one string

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

## Use installed fonts in Node.js

By default the library uses the same built-in letters on every computer.
To try installed fonts, run this example from the source checkout in Node.js 26.
It creates a page that asks for Helvetica. Check the font name and the box
in the printed note.

```sh
node --input-type=module <<'JS'
import { openPdfPages } from './src/pdf-pages/index.ts'
import { systemFonts } from './src/pdf-pages/system-fonts.ts'
import { pageFile } from './tests/helpers/pdf-page.ts'

const bytes = pageFile(
  'BT /F 16 Tf 10 50 Td (Total) Tj ET',
  '/Font<</F<</Subtype/Type1/BaseFont/Helvetica>>>>',
)
const paper = await openPdfPages(bytes, { fonts: systemFonts() })
try {
  console.log((await paper.draw(1)).notes)
} finally {
  paper.close()
}
JS
```

Pass a directory to `systemFonts('./fonts')` to search there first. The search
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

Identity-H, Identity-V and embedded CMaps are supported. Large predefined CMap collections
are omitted. If a page needs one, export the PDF again with embedded fonts and a character
map. The reader also reports substitutions for damaged fonts it cannot repair.
It limits a string to 262,144 bytes and a font to 8,192 distinct codes and 450,000 cached
outline points. Split unusually large text runs or pages if a work limit is reached.
