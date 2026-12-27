# Pictures in a PDF

Use `dataset` for a figure and `page` for a scan. Page 1 is the first page.
Dataset 0 is the first picture drawn in the file. For text and drawings, [draw the whole page](draw-pdf-pages.md).
Import `openPdfPages` from `purejsimage/pdf-pages`, open the file and pass
`await paper.draw(3, { width: 952 })` to `convert` or `openView`.

This feature needs version 0.30.0 or newer.

## Save one picture

Save this as `picture.mjs` in a Node.js project with PureJsImage installed.
Run `node picture.mjs scan.pdf` with a scan or a paper that contains a figure.
The script saves the first supported scan or the first figure. Open
`picture.png` and compare it with the page or figure the script prints.

```js
import { inspect, convert } from 'purejsimage'
import { writeFile } from 'node:fs/promises'

const file = process.argv[2]
const report = await inspect(file)
if (!report.pdf) throw new Error(report.message)
const scan = report.pdf.pages.find(p => p.scan && !p.unsupported)
if (!scan && !report.datasetCount) throw new Error(report.message)
const choice = scan ? { page: scan.page } : { dataset: 0 }
const { bytes } = await convert(file, { ...choice, format: 'png' })
await writeFile('picture.png', bytes, { flag: 'wx' })
console.log(choice)
```

For OCR, pass the saved scan to a text recognition tool. With Tesseract
installed, run `tesseract picture.png stdout` to print the text.

The command line takes the same numbers. After a local install, put `npx` before `purejsimage`. Choose a page or figure that the first
command lists.

```sh
purejsimage inspect paper.pdf
purejsimage inspect paper.pdf --page 3
purejsimage convert paper.pdf scan.png --page 3
purejsimage convert paper.pdf figure.png --dataset 4
purejsimage convert paper.pdf white.png --dataset 4 --background '#ffffff'
```

PNG keeps a figure's mask by default. The last command fills transparent parts with white.
In code, use `convert(file, { dataset: 4, format: 'png', background: '#ffffff' })`.

`view`, `preview`, `extract`, `run`, `look` and `compare` take the same two flags. For example,
`purejsimage compare old.pdf new.pdf --page 3 --align auto` compares page 3 of two files.
In `view`, `convert`, `preview` and `compare`, `--page` draws any page. Check the notes. In the
other commands it opens a scan only. A larger `--width` does not enlarge a scan or a figure.
Use `purejsimage text paper.pdf --page 3 --json` for word boxes.

## Read the report

- `pdf.pageCount` counts all pages. Each entry in `pdf.pages` gives the
  page number, rotation, width and height in PDF user units, and whether
  the page has a scan, visible text or drawings. `hiddenText` means invisible
  words, such as those that OCR adds to a scan. `purejsimage text` reads them. `firstDataset` and
  `count` give its range of figures. Pass `{ page: 3 }` to inspect one page.
- `datasetCount` counts placements. A picture that a file draws three times is three datasets, each
  with its own `pdf.page` and `pdf.region`.
  A mask attached to a picture stays with it. A stencil drawn separately
  gets its own index.
- For a scan, `preview` reports the page number in `selection.page`.
  Its `selection.dataset` gives the first figure on that page. Use only
  `page` to read the whole scan again.
- `datasets` lists up to eight figures. `pdf.omittedDatasets` counts the
  others. Pass `{ dataset: report.nextDataset }` to `inspect` when
  `nextDataset` is present. All indices work for conversion.
- Each dataset has a `pdf` field. It gives the page, source dimensions,
  encoding, bits per component, stencil flag, mask encoding, region and matrix.
- `pdf.region` is the place of the figure on its page: `{ x, y, width, height }` from the top left
  corner of the page as a viewer shows it, after cropping and rotation. It counts in the pixels
  of `view --page`, `text` and `cite`, where a US Letter page is 952 pixels wide and an A4 page 924.
  On a page that is a scan, these are the pixels of the scan.
  Pass it on as it is: `purejsimage view paper.pdf --page 3 --zoom 94,144,357,268`, or
  `cite('paper.pdf', { page: 3, region })`. It is the part that a clip leaves visible.
  A figure without `region` does not show on the page.
- `pdf.matrix` gives the exact place in PDF units, also for a turned figure. It counts down from the
  top of the displayed page, while the numbers in a PDF count up from the bottom. For
  `[a,b,c,d,e,f]`, the position of a point `(u,v)` in the unit image square is
  `(a*u+c*v+e, b*u+d*v+f)`. The image starts at its bottom left, so `d` is negative for an upright one.
- `pdf.permissions` is the signed permission word from a protected PDF.
  The reader checks the empty user password. For a file that needs a password,
  open it with a PDF program and save a copy you can read. AES needs Web Crypto.
- A page with `unsupported` set to `damaged` or `complex` cannot be read as a scan.
  A damaged page and a page with a very large drawing do not stop the others. Some of
  their figures can be missing from the list.
- The reader counts visible annotations and optional layers as drawings. Links
  without a border or appearance stream and separate Popup annotations do not count.
  A closed text note can still have a visible icon. Open these pages in a PDF
  viewer to check which marks are visible.
  A figure can include pixels that are hidden on the page.
- `pdf.rebuilt` means the reader recovered damaged cross-reference data.
  Check the page and figure numbers before using them.

## Choose the pixels

`openImage(file, { page: 3 })` and `preview(file, { dataset: 4 })` accept the
same choices. Import `preview` from `purejsimage/inspect`. In a browser pass
a File, Blob or bytes. For direct access, import `openPdf` from
`purejsimage/readers/pdf`. Call `await openPdf(bytes)`, then
`await pdf.select({ page: 1 })` to get a dataset with `readPlane`. Read all the
blocks it returns. A block can hold just a band of rows. Its `y` gives the
first row and its `stride` gives the number of bytes between rows.

Figures give 8-bit RGB at their stored size. A figure with a mask gives RGBA, and
its hidden pixels are white. By default PNG and WebP keep transparency. JPEG fills with white and
`changes` says so. A scan uses a white background
and the sharpest layer. It includes page rotation, rectangular clips, strips,
stencils, color keys and image masks. A scan must cover at least 90% of the
page on a 64 by 64 sampling grid. Hidden OCR text in render mode 3 is allowed.
With no choice, a single page opens if it qualifies as a scan. Several pages need a
choice. The scan flag describes page layout. Decoding can still fail, for example
on an unsupported color space. Stencils on scans can use DeviceGray, DeviceRGB or
DeviceCMYK fill colors. Draw the page to see pattern fills.

For JPEG figures, the reader repeats the last visible chroma sample at the edge.
For three or four components, the Adobe marker takes precedence over the PDF
ColorTransform. With four components, Adobe 0 keeps the inks and Adobe 2 converts
YCCK to CMYK. Without a marker, ColorTransform 1 selects YCCK. The default keeps
the inks. The PDF can invert all four with `Decode [1 0 1 0 1 0 1 0]`.
The reader uses the declared white point to convert Lab colors to sRGB.

JPEG rounding, JPEG 2000 reconstruction, color profiles and the way a viewer
samples image edges can change the pixel values. Keep the PDF for the original
samples. Draw the page for skewed scans, tilted clips and page graphics.
So do scans and ink figures with preblended masks, and JPEG or JPEG 2000 pictures
with a color key.

## Printing inks

Read a figure with the same [picture script](#save-one-picture). For a report
with a spot color, set `choice` to `{ dataset: 0 }` to save the first figure.
The RGB result shows the alternate color supplied by the PDF. It cannot predict
how a particular ink will look on paper.

| PDF color space or function | What the reader uses |
| --- | --- |
| Separation | One tint. `All` marks every plate. `None` leaves the page underneath visible and appears white alone. |
| DeviceN and NChannel | Up to 32 inks. The tint function supplies gray, RGB, CMYK, calibrated, Lab or ICCBased colors. Plate names and printing attributes do not change the preview. |
| Indexed | A lookup string or stream, including a table of tints. The reader uses the file's string filter for encrypted strings. |
| Type 0 | Linear interpolation in up to 12 varying dimensions. Samples can have 1, 2, 4, 8, 12, 16, 24 or 32 bits. Cubic interpolation needs a PDF program. |
| Type 2 and Type 3 | An exponential curve or a series of functions on successive intervals of one tint. |
| Type 4 | PDF calculator operators, including conditions. A program may use 64 KiB, 4,096 tokens, 32 levels of braces and 128 stack entries. |

An 8-bit JPEG can carry DeviceCMYK, a four-component ICCBased profile or
DeviceN inks. More than four inks need separate scans in the JPEG. Some PDF
viewers show a blank image for these files. DeviceCMYK uses the same conversion
as other PDF pictures. It interpolates between the 16 solid ink combinations
measured with `pdfimages`. Viewers can choose different colors.

The reader applies the image's Decode array before the tint function. A color
key uses the original samples. JPEG 2000 uses the precision in the codestream.
The PDF standard ignores Decode for JPEG 2000, but other PDF programs use it and
files rely on it, so the reader uses it too. For JPEG 2000 inks and indices, use
unsigned components of the same depth, up to 16 components. The packed samples,
RGB result and a tile must fit in memory. Embedded palettes and channel maps
need a PDF program.

The reader stores the result for each single ink value it sees, up to 256 KiB
for 16-bit samples. For several inks it keeps 1,024 combinations and checks all
the samples before reusing a color. A function can use up to 8 MiB of sample
tables. If a picture exceeds a size or work limit, export it as RGB.

## Read a region

With Node.js and PureJsImage installed, save this as `region.mjs`. Run
`node region.mjs scan.pdf` on a file whose first figure is at least 32 by 32 pixels.

```js
import { openImage } from 'purejsimage'

const figure = openImage({ file: process.argv[2], dataset: 0 })
const corner = figure.region({ x: 0, y: 0, width: 32, height: 32 })
const { width, height, data } = await corner.pixels()
console.log(width, height, data.length) // 32 32 3072
```

A figure with a mask has four values per pixel and prints 4096.

## Limits

Inspection reads the file into memory. The default metadata budget for
`inspect` is 64 MiB. For direct reads, set `openPdf(bytes, { maxMetadataBytes })`
to limit how many bytes the reader can load.
The reader limits input to 256 MiB, pages to 10,000 and figures to 20,000.
`maxPixels` counts the original pixels. `maxDecodedBytes` limits the requested
pixels in bytes. The reader checks the space for rows, tiles or whole pictures
against `maxWorkingBytes`, up to 110 MiB. The file and the output take extra space.

`preview` can read a scanned page 2, 4 or 8 times smaller. Each
pixel averages the visible samples under it. The last row and column can
cover fewer samples. With strips, clips or masks of different sizes the reader
can need the full page to do this.

For a scan with a JBIG2 mask, the reader applies the mask before averaging.
For upright scans with one ink layer over a background, it can read the ink
in bands and keep the background at its original size.
Even a small preview can need the memory of a full JPEG 2000 tile.

For its 512 pixel search view, [`findCopies`](find-copies.md) can read a
smaller JPEG 2000 ink layer while counting the original mask pixels.
If a reduced PDF view exceeds 100 KiB compressed, search tries 128 then
64 shades of gray. If neither fits, it keeps the original shades and
reopens the PDF for checks. Fine strokes and small color changes can be
harder to find. Use a larger clipping with distinctive detail.

For a JPEG figure, the reader can decode at half, quarter or eighth size.
At eighth size it produces about one pixel per 64 source pixels. It reads a
matching raw, Flate or JPEG mask in bands at its original size. For a scan
it applies the mask before averaging. Progressive JPEGs and separate scans
also need space for coefficients. Small JPEG and JPEG 2000 previews can
differ near sharp edges. Use the full size to check fine marks.

For uncompressed and Flate pictures, the reader converts only the requested
columns and rows. It also reads whole pictures in bands. This works for a
single upright picture that fills the page at its original size, including
a mask of the same size stored uncompressed or with Flate. A 32 by 32 region of
a 20 million pixel RGB picture took 114 MiB of memory in Node.js 26, or 97 MiB for a small one.
Decryption and filters before Flate can still need a copy of the stream.

Flate starts at the top. A region near the bottom costs more time than one
near the top. Read full rows in order to continue the same stream. A region
that ends early can miss damage later in the stream. Read through the last
row to check the checksum.

LZW, CCITT, JBIG2, masks of a different size or encoding, and pages with
several layers, rotation or clipping can still need a full picture, a page
and a mask in memory. Split large files into smaller PDFs when a limit is reached.

For large scans, pass an `ImageSink` as `{ sink }` in the third argument of
`convert`. Collecting a PNG in memory can take more than 128 MiB above
the input file. With a sink, the result gives the file size and report
and the sink receives the bytes as the encoder produces them.

To export a large JPEG figure in bands, save this as `export.mjs` and run
`node export.mjs paper.pdf`. It replaces `picture.jpg` if it exists.

```js
import { convert, FileSink } from 'purejsimage'

const sink = new FileSink('picture.jpg')
await convert(process.argv[2], { dataset: 0, format: 'jpeg' }, { sink })
```

## Check a collection

In a source checkout with Poppler installed, run
`node benchmark/pdf/compare.ts < paths.txt`. Put one local file path on
each line. The first file has index 0. The report uses indices and counts
so it can be shared without file names or document text.

The check compares every RGB channel of a figure to `pdfimages -png`.
It lays a figure with a mask and its reference on white first. For a scan it asks
`pdftoppm` for the same crop and pixel dimensions. It flags a mean absolute
channel difference above 5 on a scale of 0 to 255. This allows for differences
in calibrated whites and fractional image edges. A mean can hide a local
error. Check fine text and marks before using the result.

## JBIG2 scans

Use `page` to keep the printed text on a scan. Some books store the ink as
a one-bit JBIG2 mask over a color picture. Asking for the picture alone with
`dataset` applies the mask at the size of that picture, so small print is hard to read.
The page reader finds shared symbols in
`JBIG2Globals` and applies the mask when it places the picture. This gives
you the pixels of the text. You still need OCR to search it.

For example, save [Papuan plants I](https://commons.wikimedia.org/wiki/File:Descriptive_notes_on_Papuan_plants_(IA_DescriptivenoteIMuel).pdf)
as `book.pdf`. Run the following command and check the printed text on page 45.

```sh
npx purejsimage convert book.pdf page45.png --page 45
```

The decoder holds a packed page and the symbols it needs. A row of 1,583
pixels takes 198 bytes. The finished PDF page also needs space for the RGB
layers. A decode allows up to 24 million pixels per bitmap, or 36 million for a
page that is one plain region. It allows 16,384 segments, 65,536 references and
65,536 symbols and patterns with up to 32 million pixels in total. It also
limits the work and the bytes allocated across segments. If a scan exceeds these limits, export it at a lower resolution.
Color extensions and extended generic templates need another decoder.

The decoder also gives the right picture for 115 of the 117 comparable files in the
[JBIG2 tests of SerenityOS](https://github.com/SerenityOS/serenity/tree/25021aac6a9cdb59e1cbbeec6bcce97abec63908/Tests/LibGfx/test-inputs/jbig2).
The other two hold more than 65,536 symbols. Poppler can show other pixels for refinement
regions that use typical prediction.

### Read a raw mask in the source checkout

The PDF reader loads JBIG2 when needed. For a separate JBIG2 file or an
extracted PDF stream, the internal decoder also accepts bytes directly.
Run this example with Node.js 26 from the repository root. It writes a
black and white PBM image of the page 45 mask.

```js
import { readFileSync, writeFileSync } from 'node:fs'
import { decodeJbig2 } from './src/compression/jbig2.ts'

const stream = readFileSync('tests/fixtures/jbig2/papuan-i-p45.jb2')
const { width, height, data } = decodeJbig2(stream)
const header = Buffer.from(`P4\n${width} ${height}\n`)
writeFileSync('mask.pbm', Buffer.concat([header, data]), { flag: 'wx' })
```

Each row starts on a byte boundary with the leftmost pixel in the high bit.
One means black. For a PDF stream with a shared dictionary, pass the decoded
dictionary stream as `{ globals }`. For a sequential or random access JBIG2
file, pass `{ page: 2 }` for the second page. The default is page 1.
