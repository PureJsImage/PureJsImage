# Browser workers and compatibility tests

Use a Web Worker to resize photos without blocking the page. For a single
upload, try the [browser example](https://purejsimage.com/compress-image-before-upload/).
For a queue of files, set up a worker and reuse it across uploads.

## Run a thumbnail in a Web Worker

Register the codecs in a dedicated module worker. The page only needs the
client. A bundler such as Vite can build both entry points.

In `thumbnail.worker.ts` register the input and output codecs.

```ts
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { serveImageWorker } from 'purejsimage/worker'

serveImageWorker(createImageLibrary([jpegCodec, pngCodec]))
```

On the page, reuse the client for successive files. Call `client.close()`
when the page or component no longer needs it.

```ts
import { createImageWorker } from 'purejsimage/worker'

const client = createImageWorker(
  () => new Worker(new URL('./thumbnail.worker.ts', import.meta.url), { type: 'module' }),
)

export function thumbnail(file: File, signal: AbortSignal) {
  return client.run(
    file,
    { resize: { width: 800, withoutEnlargement: true }, format: 'jpeg', quality: 80 },
    { signal, onProgress: stage => console.log(stage) },
  )
}
```

The result is a `Uint8Array`. Jobs can crop, then resize by width or height
or both. Resize accepts `fit`, `kernel` and `withoutEnlargement`. Output
formats are JPEG, PNG, WebP and AVIF when registered in the worker. Use
`quality` for JPEG, WebP or AVIF. The worker runs one pipeline at a time.
It does not enable parallel codec execution.

- `File` and `Blob` are immutable. Byte arrays and buffers are copied when
  accepted. Only the visible bytes of a view are copied.
- Pass `{ transfer: true }` as the third argument with an `ArrayBuffer` or
  a `Uint8Array` covering an entire transferable buffer. All views detach
  immediately, even when queued. Cancellation and failure do not return
  ownership. An already aborted request or a full queue leaves bytes intact.
  Version 0.22.0 also checks crop and resize dimensions before transfer.
  A crop outside the photo still fails after transfer because it needs the
  image dimensions. The worker transfers the output buffer back.
- Progress stages are `opening`, `processing` and `writing` (first output
  chunk). Aborting a queued request removes it. Aborting active work
  terminates the worker so a synchronous codec can stop. A crash or timeout
  also discards the worker. The factory must return a fresh worker on each
  call. Other queued requests continue. Closing rejects all pending requests.
- The client accepts two waiting jobs by default. Set `maxQueuedJobs` to 0
  to reject work while busy. The default active `timeoutMs` is 120,000.
  `maxInputBytes` defaults to 32 MiB per job. The default queue can hold
  up to 64 MiB of waiting input plus one active job.
- In the worker, `serveImageWorker(library, { limits, maxOutputBytes })`
  sets independent limits. Defaults are 32 MiB of input, 16,777,216 pixels,
  64 MiB of decoded samples and 32 MiB of encoded output. Set both input
  limits to accept larger files. Output chunks and the final buffer can
  coexist, using up to twice the encoded size. Codec scratch, internal
  compressed data and browser overhead are additional. These limits
  cannot cap the browser process's total memory.

### Build a worker with Vite

Since version 0.29.0, codecs load some of their code on demand. `vite build` then stops with
`Invalid value "iife" for option "output.format"`, because Vite 8 writes a worker as one classic script by
default. Add this to `vite.config.ts`:

```ts
export default {
  worker: {
    format: 'es',
    rolldownOptions: { output: { codeSplitting: false } },
  },
}
```

`format: 'es'` fixes the build. `codeSplitting: false` keeps your worker in one file, so Safari runs it once.
The development server works without these settings. We ran the [React example](../examples/react-upload/) with them
in Chrome 159, Firefox and Playwright's WebKit. The worker is then one 249 kB file. JPEG XL adds its own
worker files, which load only when you use that codec.

### Workers in Safari

Some bundlers split a worker into several files, such as Vite with only `worker.format: 'es'`.
Safari then runs the main file of the worker again as soon as another file imports from it.
Your worker would have two listeners and two sets of variables. `serveImageWorker()` handles this.
In a worker of your own, keep the main file small and load your code from it:

```js
// worker.js
const work = import('./work.js')
addEventListener('message', async ({ data }) => (await work).receive(data))
```

`work.js` exports `receive` and imports PureJsImage. Webpack is not affected.

Send pixels to the page and make the bitmap there with `createImageBitmap(new ImageData(...))`.
Playwright's WebKit 27.2 on Linux crashed or drew the wrong tile when a worker sent many
`ImageBitmap` objects. We have not tested this in Safari on a Mac.

See the [browser comparison](../benchmark/ordinary/README.md#browser-thumbnail)
for the same 12 MP JPEG resized to 800 pixels on the page and in a worker.

## Compress a photo before upload

In 0.22.0, use the [upload example](../examples/worker-upload.ts)
with the JPEG worker above. Update both the page and the worker together.
An older worker can reject a job that uses these options.

The example accepts one active file up to 12 MiB. Up to three files can wait
as long as they total at most 8 MiB. Change `maxQueuedBytes` in the example's
`createImageWorker()` call to adjust that total. The client counts each
waiting file or visible byte range before copying or transferring it.
It rejects excess work with
`LIMIT_EXCEEDED`. Canceling a waiting job frees its space immediately.
Setting `maxQueuedBytes` to zero allows only the active job. Omit the option
to use the existing job count and per-file limits.

```ts
import { createUploadClient } from './worker-upload.ts'

const client = createUploadClient(
  () => new Worker(new URL('./thumbnail.worker.ts', import.meta.url), { type: 'module' }),
)
const controller = new AbortController()
const jpeg = await client.run(file, {
  format: 'jpeg',
  autoOrient: true,
  resize: { width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true },
  quality: 90,
  sizeTarget: { maxBytes: 100_000, minQuality: 45, fallbackWidth: 640 },
}, { signal: controller.signal })
```

Call `controller.abort()` to cancel. Call `client.close()` when leaving the page.

`autoOrient` defaults to false. When enabled, crop coordinates refer to the
displayed image. The worker applies orientation before cropping or resizing.

For JPEG and lossy WebP, `sizeTarget` tries up to `maxAttempts` encodes
(default 10). It starts at `quality` (default 100). If `minQuality` (default 1)
still exceeds the limit, the search can try a smaller `fallbackWidth` with
the remaining attempts. Omit that width to keep the requested dimensions.
The lower of `maxBytes` and the worker's `maxOutputBytes` wins. If nothing
fits, the job fails with `LIMIT_EXCEEDED`.

The search can retain two encoded files up to the byte limit each. It also
keeps up to 8 MiB of resized samples by default, bounded by `maxDecodedBytes`.
Use `serveImageWorker(library, { maxCacheBytes: 0 })` in the worker to
disable the sample cache. Each quality attempt then decodes and resizes the
input again. A smaller positive limit allows reuse when the resized samples fit.
Codec buffers use additional memory. Cancellation discards the active worker.

## Build a page that is one file

The short imports of version 0.29.0 and newer load the code for a format when a file needs it. A page that
people open from disk, or that must be a single file, cannot load code later. For such a page, pass
the formats to `createTools`. It returns `openImage`, `run` and `convert` for these formats only.
All of their code is in the bundle.

Save this as `app.js`. It counts the grains of a GSF height map and shows the map.

```js
import { pngCodec } from 'purejsimage/codecs/png'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'
import { createTools } from 'purejsimage/tools'

const { openImage, convert } = createTools({ codecs: [pngCodec], readers: [gsfReader] })

document.querySelector('input').onchange = async ({ target }) => {
  const [file] = target.files
  const marked = openImage(file).blur({ sigma: 1 }).threshold({ above: 'otsu' })
  const grains = await marked.objects().table()
  const { bytes } = await convert(file, { format: 'png' })
  document.querySelector('p').textContent = `${grains.rowCount} grains`
  document.querySelector('img').src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
}
```

Bundle it with `npx esbuild app.js --bundle --minify --format=esm --outfile=app.min.js`. Then put the
text of `app.min.js` in the page, because a browser does not load a module file from disk.

```html
<!doctype html>
<meta charset="utf-8">
<input type="file" accept=".gsf"><p></p><img alt="Height map">
<script type="module">/* the text of app.min.js */</script>
```

- `codecs` read and write pictures. `readers` open scientific files, maps and PDF. A file of another
  format fails with a message that names what to pass.
- Some readers recognize a file by its name. For bytes without one, set `name`, as in
  `openImage(bytes, { name: 'air.nc' })`.
- A file with a scale and an offset gives values in their unit, as with the short imports.
- A reader goes before the codecs. Leave out `tiffReader` when `tiffCodec` is enough for your files.
- Some codecs and readers, such as `tiffCodec`, load a part of themselves on use. esbuild puts these
  parts in the same file. In Vite set `build.rolldownOptions.output.codeSplitting` to `false`. In
  webpack set `module.parser.javascript.dynamicImportMode` to `'eager'`.
- With `threads`, the JPEG XL codec starts a worker from a second file. Leave `threads` unset here.

### Choose one function

After version 0.29.0, `purejsimage/tools` also makes each short function on its own. The bundle holds that function and
the formats that you pass, and no other format of the library.

```js
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pdfReader } from 'purejsimage/readers/pdf'
import { createFindCopies } from 'purejsimage/tools'

const findCopies = createFindCopies({ codecs: [jpegCodec], readers: [pdfReader] })
```

| One file for a browser, minified | JPEG only | Gzip | All formats |
| --- | ---: | ---: | ---: |
| `createInspect` for `inspect` | 239 KB | 87 KB | 4.2 MB |
| `createLocate` for `locate` | 449 KB | 166 KB | 4.5 MB |
| `createFindCopies` for `findCopies` | 498 KB | 187 KB | 4.5 MB |
| `createOpenView` for `openView` | 569 KB | 211 KB | 4.5 MB |
| `createConvert` for `convert` | 686 KB | 260 KB | 4.7 MB |

PDF adds about 185 KB, with the decoders for scans. `createConvert` makes files from a recipe. For steps such as
`threshold` use `createTools`. The report of `createInspect` names no next command.

For a page that only resizes PNG files, use `createConvert`. Pass a `File` from a file picker to
`thumbnail`. The result holds the PNG bytes, width and height.

```js
import { pngCodec } from 'purejsimage/codecs/png'
import { createConvert } from 'purejsimage/tools'

const convert = createConvert({ codecs: [pngCodec] })

export function thumbnail(file) {
  return convert(file, { format: 'png', width: 160 })
}
```

Both `createConvert` and `createTools` leave out the code for making several outputs at once and
estimating memory. For those jobs, import `convertMany` or `explainConvert` from `purejsimage/convert`.

### Make a smaller page

Use the reader and the codec directly when a page only draws one map. This is all the code for a
gray PNG from the lowest to the highest value.

```js
import { createImageLibrary } from 'purejsimage/browser'
import { pngCodec } from 'purejsimage/codecs/png'
import { createScientificFileContext } from 'purejsimage/scientific/browser'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

export async function mapToPng(file) {
  const map = await gsfReader.open(createScientificFileContext(file))
  const surface = await map.openDataset('surface')
  const [width, height] = ['x', 'y'].map(
    (id) => surface.descriptor.axes.find((axis) => axis.id === id).length,
  )
  const values = new Float32Array(width * height)
  const plane = { displayAxes: ['x', 'y'], fixedIndices: [], x: 0, y: 0, width, height }
  for await (const block of surface.readPlane(plane)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < width; x++)
        values[(block.y + y) * width + x] = view.getFloat32(y * block.stride + 4 * x, true)
  }
  let low = Infinity
  let high = -Infinity
  for (const value of values) {
    if (value < low) low = value
    if (value > high) high = value
  }
  const gray = Uint8Array.from(values, (value) => (255 * (value - low)) / (high - low || 1))
  const image = createImageLibrary([pngCodec]).fromRaw(gray, { width, height, format: 'gray8' })
  return image.encode('png').toBlob('image/png')
}
```

Draw `gray` on a canvas and leave out `createImageLibrary` and `pngCodec` for the smallest page.

| Page for a GSF map, built with esbuild | Minified | Gzip |
| --- | ---: | ---: |
| Reader and canvas | 49 KB | 16 KB |
| Reader and PNG codec | 268 KB | 95 KB |
| `createTools` with the reader and the PNG codec | 872 KB | 338 KB |
| `openImage`, `run` and `convert` from `purejsimage`, all formats | 4.71 MB | 1.64 MB |

## Compatibility coverage

The browser suite imports the real browser entry and first-party JPEG and PNG
codecs. It exercises `File`, `Blob`, `ArrayBuffer`, `Uint8Array`, `toBlob()`,
and `toUint8Array()`. Workflows cover JPEG and PNG decode, metadata, crop,
resize, EXIF orientation, rotation, alpha preservation, JPEG and PNG encoding,
and cleanup after an output failure.

The bundle check uses esbuild's browser platform and rejects any `node:` import
in the complete all-codec browser graph.

Run the compatibility suite in Chromium, Firefox and WebKit. The longest JPEG XL tests run in Chromium by default.

```sh
npx playwright install chromium firefox webkit
npm run browser:test
```

Use `npm run browser:test:full` to include the long JPEG XL tests in all three engines.
To run only Firefox, use this command.

```sh
npm run browser:test -- --project=firefox
```

CI installs each engine and its Linux libraries independently with
`npx playwright install --with-deps <engine>`.

## Chromium performance baseline

Generate the checked-in Chromium report:

```sh
npm run browser:bench
```

The suite records module initialization time, first-operation time, the median
of five warm operations, encoded or decoded output bytes, decoded-pixel
correctness, and uncompressed JavaScript and WASM response bytes loaded.
Browser memory is not reported because the tested engines do not expose one
consistent, reliable API for these measurements.

PureJsImage and native rows are complete decode-resize-encode workflows:

- PureJsImage performs its complete first-party pipeline.
- Native uses `createImageBitmap` and `OffscreenCanvas` for complete resize and
  encode.

jSquash rows intentionally time only codec decode or codec encode for JPEG,
PNG, and WebP. ImageData preparation for encode is outside the timer. These
codec-only results are not complete pipeline comparisons and must not be
presented as peers to the PureJsImage or native complete workflows.

The recorded baseline is in
`benchmark/results/browser-chromium-2026-08-08.md` and its JSON companion.
