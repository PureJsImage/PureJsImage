<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/pdf/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/pdf">Source</a>
</p>

# Convert PDF pages to PNG, JPEG or WebP

`@purejsimage/pdf` draws PDF pages as pictures and finds words with their places. It runs in Node.js 22 or newer and in browsers. It needs no native module, no GraphicsMagick and no Ghostscript.

## Installation

```sh
npm install @purejsimage/pdf
```

npm also installs [PureJsImage](https://www.npmjs.com/package/purejsimage) 0.30.0 or newer, below 1.0, and nothing else.

## Usage

Get a sample with two pages, or use your own file.

```sh
curl -fsS https://purejsimage.com/demo-data/app/pdf/sample.pdf -o sample.pdf
```

Save this as `pages.mjs` and run `node pages.mjs`.

```js
import { writeFile } from 'node:fs/promises'
import { pdfToImages } from '@purejsimage/pdf'

for await (const { page, bytes, width, height } of pdfToImages('sample.pdf', { width: 1200 })) {
  await writeFile(`page-${page}.png`, bytes)
  console.log(`page ${page}: ${width} x ${height}, ${bytes.length} bytes`)
}
```

```text
page 1: 1200 x 1553, 669158 bytes
page 2: 1200 x 1553, 163095 bytes
```

The pages come one after another, so a long document does not fill the memory with pictures.

## Find words and cut them out

```js
import { openPdf } from '@purejsimage/pdf'

const pdf = await openPdf('sample.pdf')
const { places } = await pdf.find('Quality 30', { width: 1200 })
console.log(places[0])
// { page: 1, box: { x: 863, y: 1272, width: 95, height: 25 }, line: 'Quality 70 needs 34.8 kB. Quality 30 needs' }

const { page, box } = places[0]
const image = await pdf.toImage(page, { width: 1200, region: box })
console.log(image.width, image.height, image.mimeType) // 95 25 image/png
pdf.close()
```

A box counts pixels of the page at the size you ask for. Use the same `width` for `find`, `text` and `toImage`. For larger letters, use a larger `width` in both calls.

## Calls

| Call | Result |
| --- | --- |
| `pdfToImages(input, options)` | One picture after another, with `page`. `pages: [1, 3]` chooses pages. |
| `openPdf(input, options)` | The open file. Call `close()` when you are done. |
| `pdf.pages` | `page`, `width` and `height` in points, and `rotation` of each page. |
| `pdf.toImage(page, options)` | `bytes`, `width`, `height`, `mimeType` and `notes`. Pages start at 1. |
| `pdf.text(page, options)` | `text`, and `lines` with `[word, x, y, width, height]` for each word. |
| `pdf.find(words, options)` | `places` with `page`, `box` and `line`, and `notes`. `page` searches one page only. |

`input` is a path in Node.js, a `File`, a `Blob`, bytes, or a `URL` object. A server must support byte ranges for a URL.

| Option of `toImage` | Meaning |
| --- | --- |
| `width`, `height` | Pixels of the whole page. With both, the page fits inside them. |
| `scale` | Pixels for each point. For 300 dpi use `300 / 72`. Default 1, which is 612 x 792 for US Letter. |
| `region` | A part of the page, as `{ x, y, width, height }` in pixels of the page at that size. |
| `format` | `png` (default), `jpeg`, `webp` or `avif`. |
| `quality`, `lossless`, `maxBytes` | As in [`convert`](https://purejsimage.com/docs/api/convert/) of PureJsImage. |
| `background` | The paper as `[red, green, blue]`. Default white. |
| `signal` | An `AbortSignal`. |

`openPdf` also takes `fonts`, `limits` and `signal`.

## Read the notes

`notes` says what the picture shows in another way than the file. Most files carry their fonts. When a font is missing, a note such as `Font Helvetica replaced. 27 in x 106, y 121, width 275, height 19.` tells you where the letters look different. In Node.js, `openPdf(path, { fonts: 'system' })` uses the fonts of the computer. In a browser, pass a font file: `{ fonts: { Helvetica: fontBytes } }`.

## What works

| Job | |
| --- | --- |
| Draw pages with text, vector graphics, photos and form fields | Yes |
| Words with places, and search over a line end | Yes, when the file stores its text |
| Text in scans | No. There is no text recognition (OCR). A note says when a page has no words. |
| A PDF with a password | No. Save a copy without it. |
| A file over 256 MiB | No |
| Create, edit, merge or sign a PDF | No. Use [pdf-lib](https://www.npmjs.com/package/pdf-lib) to create and change files. |
| Show a PDF with links and text selection in a page | No. Use [PDF.js](https://www.npmjs.com/package/pdfjs-dist). |

Rare features can look different from other PDF programs. Check important pages by eye.

## Browsers

```js
import { openPdf } from '@purejsimage/pdf'

const pdf = await openPdf(input.files[0])
const { bytes, mimeType } = await pdf.toImage(1, { width: 1200, format: 'webp' })
img.src = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
pdf.close()
```

Vite, webpack and esbuild load the parts for drawing when you first use them.

## Size and memory

- The package is 29 kB. PureJsImage, its only dependency, takes 23 MB in `node_modules`.
- A browser loads 336 kB of compressed JavaScript until the first page is drawn.
- Peak memory of the Node.js process at `width: 1200`: 168 MiB for one page and 306 MiB for all 414 pages of a book. Measured with Node.js 26 and PureJsImage 0.30.0 on Linux.
- The PDF itself stays in memory while it is open.

## Sources for an answer

An AI agent that quotes a document can store the exact place with it. `purejsimage/cite` makes such a citation and opens it again later. It needs a PureJsImage version after 0.30.0.

```js
import { cite } from 'purejsimage/cite'

const answer = await cite('report.pdf', { find: '23.41', near: 'output power' })
console.log(answer.found, answer.citations[0])
```

## More

[PDF pages, figures and text](https://purejsimage.com/pdf/) · [Changelog](https://github.com/PureJsImage/PureJsImage/blob/main/packages/pdf/CHANGELOG.md) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)
