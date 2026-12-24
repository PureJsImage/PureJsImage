import type { Chapter } from './types.ts'

export const workflows: readonly Chapter[] = [
  {
    id: 'resize-and-crop',
    title: 'Resize and crop',
    summary:
      'Choose what must fit. A thumbnail can have a flexible height, but a square avatar needs a crop or padding.',
    runtime: 'Node.js',
    related: ['resize', 'crop', 'smart-crop', 'auto-orient'],
    sections: [
      {
        id: 'fit',
        title: 'Keep the whole image or fill the box',
        text: "Pass just `width` to keep the proportions. With two dimensions, `fit: 'inside'` sets a maximum size and `'outside'` sets a minimum. Both keep the whole image. For an exact size, use `'contain'` to add padding or `'cover'` to crop. The `'fill'` option can stretch faces.",
        links: [
          {
            href: '/resize-image-nodejs/#srcset',
            label: 'Make multiple widths for a responsive page',
          },
        ],
      },
      {
        id: 'focal-point',
        title: 'Keep a subject in view',
        text: 'Pick a point on the upright image. Both coordinates run from 0 to 1, starting at the top left. This crop favors a subject three quarters of the way across. Near an edge, the crop stops moving before it runs out of pixels.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({
    width: 240, height: 240, fit: 'cover',
    position: { x: 0.75, y: 0.5 },
  })
  .jpeg({ quality: 85 })
  .toFile('avatar.jpg')`,
        expected:
          'The sample produces a 240 × 240 avatar.jpg. It keeps the right edge and crops the left side.',
      },
      {
        id: 'rectangle',
        title: 'Use an exact rectangle',
        text: 'If your editor returns a selection, pass its pixel coordinates to `crop()` after `autoOrient()` and before `resize()`. Scale a selection made on a preview back to the upright original first. For an automatic suggestion, pass the original open image to `smartCrop()` and inspect its result.',
        links: [
          {
            href: '/blog/sideways-phone-photos/#crop',
            label: 'Map a preview selection to the original',
          },
        ],
      },
    ],
  },
  {
    id: 'find-and-compare',
    title: 'Find, compare and read pictures',
    summary:
      'Find where a picture occurs, see what changed between two versions, take the figures out of a PDF, and show a large image to a vision model.',
    runtime: 'Node.js',
    unreleased: true,
    related: [
      'find-copies',
      'locate',
      'compare',
      'open-view',
      'open-pdf-pages',
      'convert',
      'inspect',
    ],
    sections: [
      {
        id: 'find',
        title: 'Find a crop in photos and PDFs',
        text: 'Pass a folder or a list of files, and the picture as `of`. The search reads the figures of a PDF, the layers of a PSD file and the pages of a TIFF. Each place has a `picture` that you can pass to `openView()`, `convert()` or `openImage()`, and a `box` in its pixels. This code finds the crop in a photo and in a PDF, and saves the same part at full size.',
        code: `import { writeFile } from 'node:fs/promises'
import { findCopies, openView } from 'purejsimage'

const { places, failed, notes } = await findCopies(['galaxy.jpg', 'paper.pdf'], { of: 'crop.jpg' })
for (const { picture, box } of places) console.log(picture, box)
console.log(failed, notes)

const [first] = places
if (first) {
  const view = await openView(first.picture)
  try {
    const detail = await view.zoom(first.box)
    await writeFile(detail.mimeType === 'image/png' ? 'detail.png' : 'detail.jpg', detail.bytes)
  } finally {
    await view.close()
  }
} else {
  console.log('No match confirmed. Try a larger crop.')
}`,
        expected:
          'It prints galaxy.jpg with a box at (148, 90), and figure 0 of paper.pdf with a box at (74, 45). Both `failed` and `notes` are empty for these files.',
        links: [
          { href: '/assets/readme/hubble-galaxy.jpg', label: 'Save as galaxy.jpg' },
          { href: '/demo-data/app/copies/paper.pdf', label: 'Save paper.pdf' },
          { href: '/demo-data/app/copies/crop.jpg', label: 'Save crop.jpg' },
          { href: '/copies/', label: 'Find copies in your browser' },
        ],
      },
      {
        id: 'compare',
        title: 'List what changed between two versions',
        text: "With `align: 'auto'` the two pictures can differ in size, position and rotation. In the first row, `different` is the fraction of pixels that differ in the overlap. In 8-bit color and gray pictures, the list of places can filter out compression noise, and the paper, light and contrast of another scan. When it can, `table.report` estimates how large a solid mark must be to show at about 95 of 100 places. `changes.look({ sheet: true })` draws each place large in both pictures. Set `tolerance: 0` to turn off the filter.",
        code: `import { writeFile } from 'node:fs/promises'
import { openImage } from 'purejsimage'

const changes = openImage('after.png').compare({ with: 'before.png', align: 'auto' })
const [table, picture] = await Promise.all([changes.table(), changes.file()])
for (const { x, y, width, height } of table.rows().slice(1)) console.log(x, y, width, height)
await writeFile('changes.png', picture.bytes)`,
        expected:
          'It prints three places, the largest one first: 100 308 84 33, then 532 215 40 44 and 305 43 30 30. The first row of the table covers the whole picture, so the code skips it.',
        links: [
          { href: '/demo-data/app/before.png', label: 'Save before.png' },
          { href: '/demo-data/app/after.png', label: 'Save after.png' },
          { href: '/compare/', label: 'Compare two pictures in your browser' },
          { href: '/compare/#sheets', label: 'See three sheets and the commands that made them' },
        ],
      },
      {
        id: 'pdf',
        title: 'Take the pictures out of a PDF',
        text: 'Inspect the file first. `datasets` lists the figures, and `pdf.pages` says which pages are scans. Pass `dataset` for a figure or `page` for a scanned page. To include text and drawings, use `openPdfPages` and pass the result of `await paper.draw(1)` to `convert`.',
        code: `import { writeFile } from 'node:fs/promises'
import { convert, inspect } from 'purejsimage'

const { pdf, datasets } = await inspect('paper.pdf')
console.log(pdf.pageCount, pdf.pages[0].scan)
for (const { index, width, height } of datasets) console.log(index, width, height)

const { bytes } = await convert('paper.pdf', { dataset: 0, format: 'png' })
await writeFile('figure.png', bytes)`,
        expected: 'It prints 1 false and 0 348 236, and writes the figure at its stored size.',
        links: [
          {
            href: 'https://github.com/PureJsImage/PureJsImage/blob/main/docs/pdf.md',
            label: 'Scans, masks and limits of the PDF reader',
          },
          { href: '/pdf/', label: 'Draw a whole page and read its words' },
        ],
      },
      {
        id: 'vision',
        title: 'Show a large image to a vision model',
        text: 'A model shrinks a large picture before it looks at it, and small text is lost. `openView()` makes an overview at the size that the model takes, and `hidden` says what cannot be read in it. Let the model name a region, zoom there, and convert its answer to pixels of the file with `toFile()`.',
        code: `import { writeFile } from 'node:fs/promises'
import { openView } from 'purejsimage'

const view = await openView('galaxy.jpg', { maxEdge: 480 })
await writeFile('overview.jpg', view.overview.bytes)
console.log(view.overview.tokens, view.overview.hidden)

const part = await view.zoom({ x: 280, y: 130, width: 160, height: 140 })
await writeFile(part.mimeType === 'image/png' ? 'part.png' : 'part.jpg', part.bytes)
const { x, y } = part.toFile(100, 50)
console.log(x, y)
await view.close()`,
        expected:
          'It prints about 216 tokens, a warning about letters smaller than 9 pixels, and 313 146.',
        links: [{ href: '/view/', label: 'See what a model sees in your own picture' }],
      },
    ],
  },
  {
    id: 'orientation',
    title: 'Fix photo orientation',
    summary:
      'A phone can store a photo sideways and tell the viewer how to turn it. Apply the EXIF orientation before measuring, cropping or resizing the displayed image.',
    runtime: 'Node.js',
    related: ['auto-orient', 'metadata', 'rotate', 'keep-exif'],
    sections: [
      {
        id: 'dimensions',
        title: 'Compare stored and upright dimensions',
        text: 'Read `metadata()` twice to see the effect of `autoOrient()` before writing the thumbnail. A quarter turn swaps width and height. A mirror can leave both unchanged.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const stored = await photo.metadata()
const upright = photo.autoOrient()
const display = await upright.metadata()
console.log('Stored', stored.width, stored.height)
console.log('Upright', display.width, display.height)
await upright.resize({ width: 320, withoutEnlargement: true })
  .jpeg()
  .toFile('upright.jpg')`,
        expected:
          'The sample prints Stored 1400 864 and Upright 1400 864. It writes a 320 × 197 upright.jpg.',
        links: [
          { href: '/blog/sideways-phone-photos/', label: 'See why phone thumbnails turn sideways' },
        ],
      },
      {
        id: 'mirror',
        title: 'Test a mirror as well as a turn',
        text: 'Try the orientation 6 sample as `photo.jpg`, then try orientation 2. In both results the sun should be on the left and the boat on the right. If you start from pixels a browser has already turned upright, applying the original rotation again can turn them sideways.',
        links: [
          { href: '/exif-orientation-test/#samples', label: 'Download all eight EXIF test images' },
        ],
      },
    ],
  },
  {
    id: 'convert',
    title: 'Convert image formats',
    summary:
      'Call `convert()` with a format. It reads the contents to find out what the input is, turns phone photos upright and returns the new file. It needs version 0.29.0 or newer.',
    runtime: 'Node.js',
    related: ['convert', 'convert-many', 'inspect', 'webp', 'png'],
    sections: [
      {
        id: 'one-call',
        title: 'Convert an image to WebP',
        text: 'The input can be a JPEG, PNG, WebP, AVIF, JPEG XL, JPEG 2000, GIF, TIFF or other image, and also a scientific file such as FITS or GeoTIFF. Add `width` to make it smaller. `maxBytes` sets a limit for the file.',
        code: `import { writeFile } from 'node:fs/promises'
import { convert } from 'purejsimage'

const { bytes, mimeType, width, height } = await convert('photo.jpg', { format: 'webp', width: 700 })
await writeFile('photo.webp', bytes)
console.log(mimeType, width, height)`,
        expected: 'The sample writes photo.webp and prints image/webp 700 432.',
        links: [
          { href: '/convert/', label: 'Try the image converter in your browser' },
          { href: '/docs/api/convert/', label: 'Options of convert()' },
        ],
      },
      {
        id: 'accept',
        title: 'Let the receiver decide the format',
        text: 'When a service lists the formats and the size it takes, pass them as `accept` and `maxBytes`. A file that already fits comes back unchanged.',
        code: `import { convert } from 'purejsimage'

const { mimeType, size, unchanged } = await convert('photo.jpg', {
  accept: ['jpeg', 'png', 'webp'],
  width: 1024,
  height: 1024,
  maxBytes: 100_000,
})
console.log(mimeType, size <= 100_000, unchanged)`,
        expected:
          'Prints image/jpeg true false. The sample is larger than 1024 pixels, so it becomes a smaller JPEG with a quality that fits the limit.',
      },
      {
        id: 'webp',
        title: 'Keep metadata or add other edits',
        text: '`convert()` drops EXIF, XMP and the color profile. To keep them, or to add text, filters and overlays, register the codecs for both ends and call `webp()`. Changing a filename alone leaves the bytes untouched. Reopen the saved file to check its format and dimensions.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient().keepExif().webp({ quality: 80 }).toFile('photo.webp')

const saved = await images.open('photo.webp')
const { mimeType, width, height } = await saved.metadata()
console.log(mimeType, width, height)`,
        expected: 'The sample writes photo.webp and prints image/webp 1400 864.',
      },
      {
        id: 'choose',
        title: 'Decide which details to keep',
        text: 'For a screenshot with small text, try `png()` or `webp({ lossless: true })`. For a photo, compare file size and fine detail at the intended display width. A lossless copy of a JPEG keeps the decoded pixels but cannot restore detail lost during the original compression.',
        links: [{ href: '/codecs/#choose', label: 'Choose an output format' }],
      },
    ],
  },
  {
    id: 'compression',
    title: 'Meet a file size limit',
    summary:
      'JPEGs saved at the same quality can have different file sizes. For an upload with a hard limit, set a byte budget and check the result.',
    runtime: 'Node.js',
    related: ['encode-to-size', 'jpeg', 'webp', 'resize'],
    sections: [
      {
        id: 'budget',
        title: 'Keep a JPEG under 100 KB',
        text: 'Use the exact limit in bytes. This example starts at quality 85. If the image is still too large at quality 45, the search can try a smaller width. Omit `fallbackWidth` when the dimensions must stay fixed.',
        code: `import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const result = await encodeToSize(photo.autoOrient().jpeg({ quality: 85 }), {
  maxBytes: 100_000,
  minQuality: 45,
  fallbackWidth: 960,
})
await writeFile('upload.jpg', result.data)
console.log(result.width, result.height, result.quality, result.bytes)`,
        expected:
          'The sample prints 960 592 67 99549. That means upload.jpg is 960 × 592 at quality 67 and takes 99,549 bytes.',
        links: [
          { href: '/compress-image-before-upload/#try', label: 'Try a different byte limit' },
        ],
      },
      {
        id: 'widths',
        title: 'Make WebP files in two widths for a web page',
        text: 'With a fixed width, only the quality can change. Set `quality` and `minQuality` yourself: the search starts at 100 and goes down to 1 when you leave them out. `withoutEnlargement` keeps a small photo at its own size.',
        code: `import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec, webpCodec])
for (const width of [480, 960]) {
  const photo = await images.open('photo.jpg')
  const small = photo.autoOrient().resize({ width, withoutEnlargement: true })
  const result = await encodeToSize(small.webp({ quality: 80 }), {
    maxBytes: 60_000,
    minQuality: 40,
  })
  await writeFile(\`photo-\${width}.webp\`, result.data)
  console.log(result.width, result.height, result.quality, result.bytes)
}`,
        expected:
          'The sample prints 480 296 80 28776 and 960 592 54 59666. The wide file needed quality 54 to fit into 60,000 bytes.',
        links: [{ href: '/resize-image-nodejs/#srcset', label: 'Use the widths in a srcset' }],
      },
      {
        id: 'failure',
        title: 'Handle an upload that still does not fit',
        text: 'If no attempt fits, `encodeToSize()` throws `LIMIT_EXCEEDED` before the script writes the file. Try a smaller width or lower the minimum quality. Avoid recompressing a JPEG that already meets your requirements. Another encode can increase its size.',
        links: [
          { href: '/blog/jpeg-file-size/', label: 'Compare fixed quality and fixed file size' },
        ],
      },
    ],
  },
  {
    id: 'transparency',
    title: 'Keep or remove transparency',
    summary:
      'Keep the alpha channel for artwork that appears on different backgrounds. For JPEG, choose the background color while the original alpha values are still available.',
    runtime: 'Node.js',
    related: ['from-raw', 'png', 'jpeg', 'convert-pixel-format'],
    sections: [
      {
        id: 'fade',
        title: 'Save the same fade as PNG and JPEG',
        text: 'This example builds a blue strip from scratch. Each pixel has the same blue value. Its fourth byte, alpha, rises from 0 on the left to 255 on the right.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec, jpegCodec])
const data = new Uint8Array(256 * 48 * 4)
for (let pixel = 0; pixel < 256 * 48; pixel++) {
  data[pixel * 4 + 2] = 255
  data[pixel * 4 + 3] = pixel % 256
}
const strip = images.fromRaw(data, { width: 256, height: 48, format: 'rgba8' })
await strip.png().toFile('fade.png')
await strip.jpeg({ background: '#ffffff' }).toFile('fade.jpg')`,
        expected:
          'Both files are 256 × 48. Place them on a dark page. The left edge of fade.png reveals the page while fade.jpg starts at white.',
        links: [{ href: '/raw-pixels/#try', label: 'Experiment with RGBA pixels' }],
      },
      {
        id: 'edges',
        title: 'Avoid dark edges on a logo',
        text: 'Discarding alpha exposes the hidden RGB values in transparent pixels. Adding a white background afterward cannot undo that step. Start from the transparent original and pass `background` directly to `jpeg()` so translucent edges blend with the chosen color.',
        links: [
          {
            href: '/blog/transparent-png-to-jpeg/',
            label: 'Compare the edges of three logo exports',
          },
        ],
      },
    ],
  },
  {
    id: 'raw-pixels',
    title: 'Edit raw pixels and use Canvas',
    summary:
      'Use a typed array for a custom pixel effect. In a browser, you can also pass pixels directly between PureJsImage and a 2D canvas.',
    runtime: 'Node.js',
    related: ['to-raw', 'from-raw', 'from-canvas', 'from-image-data', 'to-image-data'],
    sections: [
      {
        id: 'negative',
        title: 'Invert the colors of a thumbnail',
        text: 'Open the encoded JPEG with `open()`. Resize before calling `toRaw()` so the array holds only the thumbnail. Each group of four bytes in `rgba8` contains red, green, blue and alpha. Change the first three and leave alpha alone.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open('photo.jpg')
const { data, width, height, stride } = await photo.autoOrient()
  .resize({ width: 320 })
  .toRaw({ format: 'rgba8' })
console.log(width, height, stride, data.byteLength)

for (let i = 0; i < data.length; i += 4) {
  data[i] = 255 - data[i]
  data[i + 1] = 255 - data[i + 1]
  data[i + 2] = 255 - data[i + 2]
}
const negative = images.fromRaw(data, {
  width, height, format: 'rgba8', ownership: 'borrow',
})
await negative.png().toFile('negative.png')`,
        expected:
          'The sample prints 320 197 1280 252160 and writes a 320 × 197 negative.png. The raw array takes 1,280 bytes per row and 252,160 bytes in total.',
        links: [{ href: '/raw-pixels/#try', label: 'Try the pixel art demo' }],
      },
      {
        id: 'layout',
        title: 'Check the row size and ownership',
        text: "If you already have pixels, start at `fromRaw()`. For a padded array, set `stride` to the distance in bytes between row starts. In RGBA8 the red byte at (x, y) is at `y * stride + x * 4`. The default copies the pixels. With `ownership: 'borrow'`, leave them unchanged until all processing finishes.",
        links: [{ href: '/raw-pixels/#jimp-bitmap', label: 'Reuse a Jimp bitmap' }],
      },
      {
        id: 'canvas',
        title: 'Move pixels to or from a canvas',
        text: 'Import `createImageLibrary` from `purejsimage/browser`. Use `fromCanvas()` for a snapshot of a readable 2D canvas or `fromImageData()` for a selection from `getImageData()`. To draw the result, pass `await image.toImageData()` to `putImageData()`. If exact translucent colors matter, keep the array. Canvas can round them.',
        links: [
          { href: '/raw-pixels/#resize-imagedata', label: 'Draw a resized gradient' },
          { href: '/raw-pixels/#canvas-to-png', label: 'Save a canvas as a PNG Blob' },
        ],
      },
    ],
  },
  {
    id: 'watermarks',
    title: 'Add a logo or text watermark',
    summary:
      'Resize the photo first to keep a consistent margin. Use an image overlay for a logo or a font file for a short caption.',
    runtime: 'Node.js',
    related: ['composite', 'text', 'metadata', 'from-canvas'],
    sections: [
      {
        id: 'logo',
        title: 'Place a transparent PNG in the corner',
        text: 'This example builds a white check mark on a transparent background. Each number gives the row of one white pixel in the next column. To use your own logo, pass the encoded PNG bytes to `composite()` and subtract its width and height when placing it.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const pixels = new Uint8Array(7 * 5 * 4)
const rows = [2, 3, 4, 3, 2, 1, 0]
for (let x = 0; x < rows.length; x++) {
  const start = (rows[x] * 7 + x) * 4
  pixels.fill(255, start, start + 4)
}
const mark = await images.fromRaw(pixels, {
  width: 7, height: 5, format: 'rgba8',
}).resize({ width: 56, kernel: 'nearest' }).png().toBuffer()

const photo = await images.open('photo.jpg')
const preview = photo.autoOrient().resize({ width: 640 })
const { width, height } = await preview.metadata()
await preview.composite(mark, {
  left: width - 56 - 16, top: height - 40 - 16, opacity: 0.8,
}).jpeg({ quality: 90 }).toFile('marked.jpg')`,
        expected:
          'The sample writes a 640 × 395 marked.jpg with a 56 × 40 check mark inset 16 pixels from the right and bottom edges.',
        links: [
          { href: '/guides/text-watermark/#placement', label: 'See how to calculate the margins' },
        ],
      },
      {
        id: 'caption',
        title: 'Write a short label',
        text: 'Load TrueType or OpenType font bytes with `loadFont()` from `purejsimage/text`. Pass that font to `text()` with a size and color. A CSS family name or a Jimp bitmap font will fail. For a label with its own background, draw it on a small PNG and reuse the encoded bytes across photos.',
        links: [
          {
            href: '/guides/text-watermark/#run',
            label: 'Run the DRAFT watermark example with your font',
          },
        ],
      },
      {
        id: 'drawing',
        title: 'When to draw in Canvas',
        text: 'The text renderer does not handle complex shaping, bidirectional layout or color glyphs. In a browser, draw those labels, freehand signatures or vector paths on a transparent 2D canvas. Import `createImageLibrary` from `purejsimage/browser`, then pass the bytes from `await images.fromCanvas(canvas).png().toUint8Array()` to `composite()`.',
        links: [{ href: '/raw-pixels/#canvas-to-png', label: 'Turn Canvas artwork into a PNG' }],
      },
    ],
  },
  {
    id: 'animation',
    title: 'Work with animations',
    summary:
      'Select one frame for a poster or open the whole animation to resize and convert every frame.',
    runtime: 'Node.js',
    related: ['open', 'gif', 'png', 'webp'],
    sections: [
      {
        id: 'poster',
        title: 'Pick a still frame',
        text: "Frame numbers start at zero. Use `images.open('flip.gif', { frame: 1 })` for the second frame. In an animated PNG, the default image can be a separate preview. Request `frame: 0` explicitly for the first animation frame.",
      },
      {
        id: 'all-frames',
        title: 'Make a two-frame GIF and convert it to APNG',
        text: 'Create a thumbnail and a horizontal mirror of it. Each GIF frame takes a full canvas of RGBA pixels and a duration in milliseconds. Open the GIF with `animated: true` so `png()` writes both frames.',
        code: `import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { encodeGifAnimation, gifCodec } from 'purejsimage/codecs/gif'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, gifCodec, pngCodec])
const photo = await images.open('photo.jpg')
const thumb = photo.autoOrient().resize({ width: 160 })
const first = await thumb.toRaw({ format: 'rgba8' })
const second = await thumb.flop().toRaw({ format: 'rgba8' })
const frames = [
  { data: first.data, durationMs: 750 },
  { data: second.data, durationMs: 750 },
]
const gif = encodeGifAnimation(frames, {
  width: first.width, height: first.height, loop: 0,
})
await writeFile('flip.gif', gif)

const clip = await images.open('flip.gif', { animated: true })
await clip.png().toFile('flip.png')`,
        expected:
          'The sample produces a 160 × 99 GIF and a matching animated PNG. Open both in a browser. They alternate between the original and the mirror every 750 ms and repeat indefinitely.',
        links: [{ href: '/codecs/#gif', label: 'Check GIF animation options' }],
      },
      {
        id: 'alpha',
        title: 'Watch for changes in transparency',
        text: 'GIF pixels are either transparent or opaque. To keep translucent edges, start with the original frames and use animated PNG or WebP. Converting an existing GIF cannot bring back intermediate alpha values.',
        links: [{ href: '/codecs/#webp', label: 'Check WebP output options' }],
      },
    ],
  },
]
