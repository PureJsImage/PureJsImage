# Read a folder with `npx purejsimage text reports`

## Quick Answer

Read the words once and save them. The folder command needs a version after 0.31.0.

```sh
npx purejsimage text reports --output words.txt
npx purejsimage text report.pdf label.jpg --words tesseract --output words.jsonl
npx purejsimage text report.pdf --pages 2-9
```

- A folder includes subfolders. A list follows the order you give. Each page starts with its file and page number.
  For one PDF you get up to 20 pages and a command for the rest. Use `--pages all` for the whole file or
  `--pages 3,5` for two pages.
  Folders and lists read all pages by default. `--page N` keeps the single page form without a heading.
- The summary on stderr names each page where no words were read. Use `--json` for all notes by page. A file that fails has an error and the others continue.
  Check for exit code 2. `--output` needs a new file. It prints a count and the notes.
- Install [Tesseract](scans.md) for photos, TIFF pages and PDF scans. The command prepares one picture at a time
  and runs up to four copies of Tesseract, one per available CPU. Output keeps the order of the inputs.
  A separated caption can get a second try. Pictures use up to 24 million pixels. For animations it reads the first frame.
- Check `~~crossed~~`, `[hidden words]` and `[? uncertain]` in the picture before using a value.
  A value printed over a patch can share its box with an older value underneath. A missing mark does not prove
  a value is current. Invisible words stored with a scanned page get `[? word]`. The picture can show the word
  even when the PDF hides its text layer.
- `--json` and `.jsonl` give one JSON line per page with `file`, `page`, `pageCount`, `lines`, `notes` and `doubts`.
  In a doubt, `line` and `word` count from zero into `lines[line][word]`. Read `kind` and `reason`.
  A failed file or page has `error` instead of `lines`.

### Read a folder in Node.js or a list of files in a browser

```js
import { readText } from 'purejsimage/pdf-pages'

for await (const page of readText('reports')) {
  if ('error' in page) console.warn(page.file, page.error)
  else console.log(page.file, page.page, page.lines, page.notes, page.doubts)
}
```

In a browser, pass the files from a file picker in place of the path. In either runtime you can pass a list of
`{ name, input }` with bytes for each file. For a path to one PDF or an array with one PDF, the function reads up to 20 pages.
Pass `{ pages: 'all' }` for the whole file. Folders and longer lists include all pages by default.
Pass `{ pages: '2-9' }`
to choose a range and a [function in `words`](scans.md) to read pictures. The function never starts a program.

### Check one PDF page

```sh
npx purejsimage view report.pdf --page 2
npx purejsimage text report.pdf --page 2 --json
npx purejsimage view report.pdf --page 2 --zoom 90,160,770,350
```

1. Look at the picture named in the first reply, and read its notes.
2. The second reply has `lines`. Each line is a list of `[word, x, y, width, height]`. `pageCount` is the
   number of pages. Word order follows the text. Boxes stay on the page as it opens.
3. Zoom with a box from there. The boxes belong to the `width` and `height` in the same reply.

This needs version 0.30.0 or newer. Drawing pages is a separate import, `purejsimage/pdf-pages`. For
stored figures and scans use `convert` or `openView` with `{ file: 'report.pdf', dataset: 0 }`.
[`inspect`](inspect.md) lists them.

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
  `hiddenText: true` for such a page. If `lines` is empty, check the notes. A photo can still have a caption. To
  read the picture, pass a function in `words`, or use `--words tesseract`.
  [Read a scan](https://github.com/PureJsImage/PureJsImage/blob/main/docs/scans.md) shows both. This needs a version after 0.31.0.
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
