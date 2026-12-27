# Draw PDF pages and read their words

## Quick Answer

```sh
npx purejsimage text reports --output words.txt --check check.png
npx purejsimage view report.pdf --page 2
npx purejsimage text report.pdf --page 2 --json
npx purejsimage view report.pdf --page 2 --zoom 90,160,770,350
```

1. The first command reads all PDF files and pictures of a folder. It needs a version after 0.31.0.
2. Look at the picture named in the second reply, and read its notes.
3. The third reply has `lines`. Each line is a list of `[word, x, y, width, height]`. `pageCount` is the
   number of pages.
4. Zoom with a box from there. The boxes belong to the `width` and `height` in the same reply.

Drawing pages is a separate import, `purejsimage/pdf-pages`, since version 0.30.0. For stored figures and scans
use `convert` or `openView` with `{ file: 'report.pdf', dataset: 0 }`. [`inspect`](inspect.md) lists them.

## Read a folder

- `text` takes a folder or files. Each page starts with its file and page number.
- One PDF gives its first 20 pages and the command for the rest. `--pages all`, `2-9` or `3,5` chooses. A folder
  gives all pages.
- Look at the picture before you use a word in `~~crossed out~~`, `[hidden words]` or `[? unsure]`. A value without
  a mark can still be an old one. Such signs of the page itself get a backslash.
- `--check check.png` frames the marked words on up to eight [sheets](evidence.md#check-the-pictures).
  In code use `checkSheets(file, readText([file]))` from `purejsimage/cite`.
- `[x]` is a chosen check box and `[ ]` an empty one, `☒` and `☐` in `lines`. `[no text]` in a form is a
  place without words, such as for a signature.
- `--json` prints one line per page with `lines`, `notes` and `doubts`. A doubt names its `line` and `word`, counted
  from zero. A file that fails has an `error`, and the exit code is 2.
- `--words tesseract` reads photos and scans too, when Tesseract is installed.

```js
import { readText } from 'purejsimage/pdf-pages'

for await (const page of readText('reports')) {
  if ('error' in page) console.warn(page.file, page.error)
  else console.log(page.file, page.page, page.lines, page.doubts)
}
```

In a browser pass the files of a file picker, or a list of `{ name, input }` with bytes. `{ pages: 'all' }` works too.

## In code

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('report.pdf', { fonts: 'system' })
try {
  console.log(paper.pages.length) // 2
  const page = await paper.draw(2, { width: 952 })
  await writeFile('page-2.png', (await convert(page, { format: 'png' })).bytes)

  const { lines, notes } = await paper.text(2, { width: 952 })
  console.log(page.notes, notes) // [] []
  const row = lines.find(([first]) => first[0] === '30')
  console.log(row.map(([word]) => word).join(' ')) // 30 15.8 0.38 2.57

  // Look at the last number three times larger, with some space around it.
  const [, x, y, width, height] = row.at(-1)
  const region = { x: 3 * x - 30, y: 3 * y - 30, width: 3 * width + 60, height: 3 * height + 60 }
  const detail = await paper.draw(2, { width: 3 * 952, region })
  await writeFile('number.png', (await convert(detail, { format: 'png' })).bytes)
} finally {
  paper.close()
}
```

- `pages` lists the number, the size in points and the rotation of each page. Numbers start at 1.
- `draw` and `text` take one of `width`, `height` or `scale`, and a `region` in pixels of that size.
  Without them one point is one pixel. Use the same size for both, so that the boxes fit.
- Pass a drawn page to `convert`, `openView`, `openImage`, `locate` or `compare`. You can close the
  document first.
- In a browser pass a File, Blob or bytes and import `convert` from `purejsimage/browser`.

## Check the notes before you quote

`notes` of a drawing are objects with a kind, a count and a box. Those of `text` are strings. They name
fonts that were replaced, letters without a known character and parts that were skipped.

- **Numbers in a table:** use [`readTables` or `npx purejsimage tables`](tables.md). It gives each value the names of its
  row and column, also for merged cells. An empty cell has no word here. Compare the sign and the decimal point with the
  drawing.
- **Scans:** words exist only if the file has a text layer, and that text can have mistakes. `inspect` says
  `hiddenText: true` for such a page. A note says when the picture has more words than
  the stored ones, such as a scan with a stamp. To read it, pass a function in `words`, or use `--words tesseract`.
  [Read a scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) shows both.
- **Formulas:** a raised or lowered letter can join the word beside it. Look at the drawing.
- **Forms:** values of fields count as words. A note says when a value and its saved picture differ.
- **Search:** the text keeps hyphens at line ends. A phrase can run over two lines. For Chinese, Japanese
  and Korean a "word" is a run between gaps, so search inside it with `includes`.

## Fonts

Most files carry their fonts. For the others the command and `openPdfPages` with `fonts: 'system'` use the fonts of the
computer. Without that option you get built-in letters and the same picture everywhere. In a browser supply
the font: `openPdfPages(bytes, { fonts: { Helvetica: fontBytes } })`.

## Limits

- A file can be up to 256 MiB. A PDF with a password does not open. Save a copy without it.
- `limits` holds `maxPixels`, `maxDecodedBytes`, `maxWorkingBytes` and `maxPageSteps`. If a page needs too
  much work or memory, the error names the limit. Draw a smaller `region` or `scale`, or raise that limit.
- When a drawing could cover a word, `text` and `readText` check up to 3,000 words on a PDF page of up to
  6 million pixels. A note says when they could not check it. Use `view` to inspect the value.
- Colors are for a screen. Check printing inks and overprint in a PDF viewer.

[All details](https://github.com/PureJsImage/PureJsImage/blob/main/docs/draw-pdf-pages.md): large maps, forms,
patterns, right-to-left text and memory.
