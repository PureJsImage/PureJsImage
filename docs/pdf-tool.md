# PDF to image and text

## Quick Answer

Open a PDF on [PDF to image and text](https://purejsimage.com/pdf/). The page draws in your browser.
Save it as PNG, search the whole file for a word, or copy the text with the position of each word.
The file stays on your computer. In code, use `openPdfPages` from `purejsimage/pdf-pages`.

## Use the page

Choose **Try the sample** for a report of two pages with a photo, a table and a chart.

- **Previous**, **Next** and the page number change the page. **+** draws it larger.
- Type a word or a phrase in **Find in this PDF** and press Enter. The page marks the matches and
  lists them for the whole file, up to 500. Press Enter again for the next one. Capital letters and
  accents do not matter. A word that is split with a hyphen at the end of a line is found too.
- **Copy text** copies the page. **Copy words and boxes as JSON** gives `lines` of
  `[word, x, y, width, height]`, with the width and height of the page they were measured on.
- **Save PNG** takes a width from 16 to 10,000 pixels. The height follows the page.
- Read **Notes about this page** before you quote a number. It names fonts that were replaced and
  parts that were skipped. **Show where** marks the place.

A browser gives a page no access to the fonts of the computer. A PDF without its fonts gets plain
built-in letters. A scan has no words unless someone added a text layer. Save the PNG and open it in a
text recognition (OCR) program, or [find a value in a scan](https://purejsimage.com/guides/read-scanned-pdf/)
with the command and Tesseract. A PDF that needs a password does not open here.

## Run it in Node.js

This needs Node.js 22 or newer and version 0.30.0 or newer. Save the
[sample](https://purejsimage.com/demo-data/app/pdf/sample.pdf) as `sample.pdf`, save this as `pages.mjs`
and run `node pages.mjs`. It writes `page-1.png` and `page-2.png` and prints the place of the word
CIEDE2000 on both pages.

```js
import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'
import { openPdfPages } from 'purejsimage/pdf-pages'

const paper = await openPdfPages('sample.pdf', { fonts: 'system' })
try {
  for (const { page } of paper.pages) {
    const picture = await paper.draw(page, { width: 1600 })
    const { bytes } = await convert(picture, { format: 'png' })
    await writeFile(`page-${page}.png`, bytes)

    const { lines, notes } = await paper.text(page, { width: 1600 })
    for (const [word, x, y, width, height] of lines.flat())
      if (word === 'CIEDE2000') console.log({ page, word, x, y, width, height })
    console.log(picture.notes, notes) // what was skipped or replaced
  }
} finally {
  paper.close()
}
```

In a terminal:

```sh
npx purejsimage text sample.pdf --page 2 --json
npx purejsimage convert sample.pdf page-2-952.png --page 2 --width 952
```

The first line prints the words of page 2 with their boxes. Its JSON also gives the `width` that the
boxes belong to, here 952 pixels. The second line draws the page at that width, so each box marks its
word in the PNG. A page of another size can give another width. Use the number from your JSON.

## Show a page in the browser

The HTML needs `<input type="file" id="pdf">`, `<img id="page">` and `<pre id="text">`. Bundle the
script with Vite, esbuild or webpack.

```js
import { convert } from 'purejsimage/browser'
import { openPdfPages } from 'purejsimage/pdf-pages'

document.querySelector('#pdf').onchange = async ({ target }) => {
  const paper = await openPdfPages(target.files[0])
  const page = await paper.draw(1, { width: 1200 })
  const { bytes } = await convert(page, { format: 'png' })
  const { lines } = await paper.text(1, { width: 1200 })
  paper.close()

  const png = new Blob([bytes], { type: 'image/png' })
  document.querySelector('#page').src = URL.createObjectURL(png)
  document.querySelector('#text').textContent =
    lines.map((line) => line.map(([word]) => word).join(' ')).join('\n')
}
```

For your own fonts, pass `{ fonts: { Helvetica: bytes } }` to `openPdfPages`. The
[guide to PDF pages](https://github.com/PureJsImage/PureJsImage/blob/main/docs/draw-pdf-pages.md) has
regions, tables, forms and the list of limits.

## When to use something else

[PDF.js](https://mozilla.github.io/pdf.js/) is a full viewer with text selection, links and passwords.
[PDFium in WebAssembly](https://www.embedpdf.com/docs/pdfium/introduction) draws pages with the engine
of Chrome. [MuPDF.js](https://mupdf.readthedocs.io/en/latest/reference/javascript/) also edits and
writes PDFs, under the AGPL or a commercial license. The
[page](https://purejsimage.com/pdf/#alternatives) compares their sizes and licenses.
