# Will this image job fit?

## Quick Answer

Start with the thumbnail you want. Set `maxManagedBytes` to limit the buffers for one conversion.
If collecting the file costs too much, a sink can write the same bytes as they arrive.

## Resize an upload

Use Node.js 26 and run `npm install purejsimage`. The first example needs 0.33.0 or newer.

Save the
[6000 × 4000 photo](https://raw.githubusercontent.com/PureJsImage/PureJsImage/main/benchmark/agent-tasks/inputs/geyser.jpg)
as `geyser.jpg`. Put these three blocks in `photo.mjs` and run `node photo.mjs`.

```js
import { readFile, writeFile } from 'node:fs/promises'
import { convert, explainConvert } from 'purejsimage/convert'

const file = await readFile('geyser.jpg')
const recipe = { format: 'jpeg', width: 800, quality: 80 }
const ordinary = await convert(file, recipe)
await writeFile('ordinary.jpg', ordinary.bytes, { flag: 'wx' })
```

## Limit one call

Pass a positive whole number of bytes as `maxManagedBytes` in the third argument. Try 8 MiB.
`explainConvert` reads headers without decoding pixels. The default destination, `collect`,
counts the encoded chunks and a contiguous copy. Its bound can exceed the finished file size.

```js continued
const maxManagedBytes = 8 * 1024 * 1024
for (const destination of ['collect', 'sink']) {
  const { managedMemory } = await explainConvert(file, recipe, {
    maxManagedBytes, destination
  })
  const { status, requiredBytes, reason } = managedMemory
  console.log(destination, status, requiredBytes ?? reason)
}
```

## Retry once with a sink

Expect `collect over` and `sink fits`. The limited call checks again. It refuses before
writing and offers a sink. Keep the same input, recipe and limit.

```js continued
import { createWriteStream } from 'node:fs'
import { nodeSink } from 'purejsimage/streams/node'

try {
  const result = await convert(file, recipe, { maxManagedBytes })
  await writeFile('limited.jpg', result.bytes, { flag: 'wx' })
} catch (error) {
  const d = error.details
  if (d?.stage !== 'plan' || d.limit !== 'maxManagedBytes' ||
      d.bytesWritten !== 0 || !d.alternatives?.some(
        a => a.change === 'sink' && a.sameOutput
      )) throw error
  const out = createWriteStream('limited.jpg', { flags: 'wx' })
  await convert(file, recipe, { maxManagedBytes, sink: nodeSink(out) })
}
const saved = await readFile('limited.jpg')
console.log('Same file?', saved.equals(ordinary.bytes)) // Same file? true
```

Open a fresh destination only for `fits`. Wait for each write and release its chunk.

## Which resizes have a bound?

Still JPEG, PNG and WebP can each produce JPEG, PNG or WebP, including at
original size. The extended coverage needs version 0.34.0 or newer.

| Input | Supported cases |
| --- | --- |
| JPEG | Baseline and progressive |
| PNG | Palette, alpha, Adam7 and up to 16 bits for color |
| WebP | VP8, VP8L and alpha |
| Stream with `inputBytes` | Single-pass baseline JPEG or buffered WebP |

Use upright `region` coordinates. `inside`, `fill`, `cover` and `contain` all work.
A turn can need the whole image. Try `{ format: 'webp', width: 320, height: 320,
fit: 'cover' }` for an avatar. Use `contain` for a fixed canvas. A matching shape may leave no border.

- `accept` can return the original or try several formats. Allow room for the
  largest trial and result. Every possible writer needs a bound.
- All three formats take `maxBytes` or `maxBase64Bytes`. For searches that can
  shrink the image, keep the first width plus height at most 8192 pixels.
- [Uploads](uploads.md) can use `describe`, basic tags and `color: 'keep'`.
  `verify` requires collected bytes. The plan counts the higher of encoding
  and checking peaks. See `managedMemory.buffers`.

Animation, 16-bit gray PNG, HEIC, AVIF, raw pixels and URLs lack this bound.
A pixel cap alone cannot limit memory.

### Stream input

Save as `stream.mjs` beside `geyser.jpg` and run `node stream.mjs`.
Planning consumes the stream. Open it again for conversion.

```js
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { convert, explainConvert } from 'purejsimage/convert'

const open = () => Readable.toWeb(createReadStream('geyser.jpg'))
const recipe = { format: 'webp', width: 800 }
const options = {
  inputBytes: (await stat('geyser.jpg')).size,
  maxManagedBytes: 32 * 1024 * 1024
}
const { managedMemory } = await explainConvert(open(), recipe, options)
if (managedMemory.status !== 'fits') throw Error(managedMemory.reason)
const file = await convert(open(), recipe, options)
console.log(file.width, file.height) // 800 533
```

For a one-time stream, call `convert` once with the limit or store it first.
Give the exact length. Each chunk's backing buffer can be at most 4 MiB.
The stream stays locked. For progressive JPEG, `accept`, `color: 'keep'` or
repeated JPEG reads, use a file or bytes. WebP keeps the compressed file.

## Several sizes under one limit

Give `explainConvertMany` and `convertMany` the same recipes and limit.
Read `outputs` per file and `managedMemory` for the batch, including earlier files.
`strategy.passes` lists shared reads. A tighter limit can split a pass.
Without a limit, plans also describe data outputs even when the bound is unknown.

## Share a limit across requests

Import `MemoryBudget` from `purejsimage/convert`. Create `new MemoryBudget(bytes)`
once and pass it as `memoryBudget`. With `maxManagedBytes`, the smaller cap applies.
Jobs queue in order but can fail early at inspection. Streams and large headers
may wait. Cancel a waiter with `signal`. For a response deadline, run the timer
outside the busy thread. Cap concurrent uploads and input bytes separately.

Never await another job on the same budget inside a sink. It can wait forever
for the outer job to release memory. Start it afterwards or use a separate budget.

## When to stop

- `fits` gives an upper bound in `requiredBytes`. Decoding can still fail.
- `over` gives `LIMIT_EXCEEDED`. `unknown` gives `UNSUPPORTED_OPERATION`.
  Read `reason`. A partial count cannot prove the job fits.
- For `error.details.limit === 'maxManagedBytes'` check `allowed` and `required`
  when present. Each entry in `details.alternatives` offers a `change` such as
  `sink`, `bytes` or `format`, with `sameOutput` and sometimes `requiredBytes`.
  If only header costs are known, try `explainConvert`. HEIC may need both
  `codecs` and a separate limit on pixels. Check the new plan.
  A missing host feature is named in `details.missing`.
- Discard partial writes. A planning refusal writes zero bytes. A sink error can lack `details.bytesWritten`.

The Node CLI uses a sink with `--max-managed-bytes`. Omit `--verify`.
Remove `--explain` to write to a new file.

```sh
npx purejsimage convert geyser.jpg new.jpg --width 800 --quality 80 --max-managed-bytes 8388608 --explain
```

## Choose a host

Allow extra space for input, queues, retained results, runtime and garbage collection.
Measure peak RSS under load. See [Lambda results](https://purejsimage.com/benchmarks/memory/#lambda).

### Optional WebAssembly

To speed up JPEG reading and resizing, save as `fast.mjs` and run `node fast.mjs`.
Keep the JavaScript writer for repeatable bytes. SIMD rounding can change the
size and decoded colors. [Compare costs by format](https://purejsimage.com/api/#wasm-acceleration).

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createWasmJpegAccelerator } from 'purejsimage/accelerators/wasm/jpeg'
import { wasmResizeAccelerator } from 'purejsimage/accelerators/wasm/resize'

const images = createImageLibrary({
  codecs: [jpegCodec],
  accelerators: [
    createWasmJpegAccelerator({ minimumEncodePixels: Number.MAX_SAFE_INTEGER }),
    wasmResizeAccelerator
  ]
})
const photo = (await images.open('geyser.jpg')).autoOrient()
await photo.resize({ width: 800 }).jpeg({ quality: 80 }).toFile('fast.jpg')
```

## Which limit applies?

A MiB is 1,048,576 bytes.
The ordinary photo path reads its own headers. The read counters apply to inspection sessions.

| Option | Default | Who checks it and when |
| --- | --- | --- |
| `limits.maxInputBytes` | 256 MiB | The image codec checks the compressed file size when opening a photo. |
| `limits.maxPixels` | 268,435,456 pixels | The reader checks the canvas before resizing. |
| `limits.maxDecodedBytes` | 1 GiB | The reader checks decoded storage, including at least four bytes per canvas pixel for a photo. The JPEG decoder also checks coefficient storage. |
| `limits.maxWorkingBytes` | 512 MiB, at most 1 GiB | Inspection checks preview canvases and scientific display buffers. Streaming JPEG bypasses the canvas check for this limit. |
| `limits.maxMetadataBytes`, `limits.maxMetadataReads` | 64 MiB, 16,384 reads | Inspection counts bytes and requests across sources while reading metadata. |
| `limits.maxExecutionBytes`, `limits.maxExecutionReads` | 512 MiB, 65,536 reads | The measurement reader counts bytes and requests during numerical work. |
| `limits.maxIdentityBytes` | 512 MiB | The identity check counts bytes across resources in one complete hash pass. |
| `limits.maxPageSteps` | 600,000,000 steps | The PDF renderer counts work while drawing one page. |
| `maxManagedBytes` | Off | `convert` checks the managed buffers of one job before writing. |
| Recipe `maxPixels` | Off | The resize step limits output pixels. |
| Recipe `maxBytes` | Off | The encoder checks the finished file in bytes and can try other qualities or sizes. |
| Recipe `maxBase64Bytes` | Off | The encoder allows three file bytes per four whole Base64 characters. The tighter file limit wins. |
| [JPEG pass `maxWorkingBytes`](https://github.com/PureJsImage/PureJsImage/blob/main/docs/image-pipeline.md#limit-jpeg-working-memory) | Required by `encodeWithBudget`, optional for variants | The pipeline checks managed buffers for the JPEG pass after opening the source. |
| Variant `maxBatchBytes` | 64 MiB | Variants group outputs by area at four or more bytes per pixel. A larger output runs alone. |
| `memoryBudget` | Off | Calls that share one budget wait for their managed buffers to fit. |
