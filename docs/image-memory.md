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

The example keeps both files to compare them. In a service, plan for a sink first.
Open the destination only for `fits`. A refused call can leave an empty file that
blocks a retry with `wx`. Wait for each write and release its chunk.

See the [Node, Lambda and Worker adapters](https://github.com/PureJsImage/PureJsImage/tree/main/examples/image-memory).
Use a fresh private path in Node or Lambda. Read a Worker response stream as the job runs.

## Which resizes have a bound?

Use a smaller size with `inside` or `fill`. Choose one output format per recipe.
A URL, crop or `accept` has no bound here. New pairs and streams need a version after 0.33.0.

| Input | Output | Conditions |
| --- | --- | --- |
| JPEG | JPEG, WebP | Baseline or progressive. Can turn the photo and handle ICC profiles. |
| PNG | PNG, JPEG, WebP | Upright still, up to 8 bits per sample, no interlacing or ICC. JPEG fills transparency. For PNG output omit background and file limits. |
| WebP | JPEG, PNG, WebP | Upright still VP8 or VP8L. Alpha, EXIF and XMP are allowed. No ICC or other extra chunks. |
| Stream with `inputBytes` | As above for JPEG or WebP input | One baseline JPEG pass or a buffered WebP. |

PNG can need both `DecompressionStream` and `CompressionStream`.
For JPEG and WebP output, `maxBytes` counts the best file and current trial even
with a sink. WebP to PNG can use a file limit too. For searches that shrink
the picture, keep the first output width plus height at most 8192 pixels.

For [uploads](uploads.md), `describe`, `verify` and `metadata: 'basic'` fit in the
plan. Verification needs collected bytes. The plan counts the higher of the
encoding and checking peaks. Use `color: 'srgb'`. Keeping a profile with
`color: 'keep'` has no bound. See `managedMemory.buffers` for the breakdown.

### Stream input

Pass a `ReadableStream<Uint8Array>` with its exact byte count as `inputBytes`.
In Node use `Readable.toWeb(stream)`. Each chunk's backing buffer can be at most
4 MiB. A baseline JPEG stream keeps a 512 KiB header and a moving 512 KiB window.
Description may skip tables beyond the header. Use a file for progressive JPEG
or repeated scans. WebP keeps the compressed file and can read it again.
Planning consumes a stream. It stays locked. Discard partial writes on failure.

## Several sizes under one limit

Pass the same named recipes and `maxManagedBytes` to `explainConvertMany` and `convertMany`
from `purejsimage/convert`. The limit includes files kept from earlier passes.
Read `plan.strategy.passes` for the output names, JPEG scales and retained buffers.
The planner tries the fewest passes first, then the lowest peak. Read `plan.outputs`
for each recipe and `plan.managedMemory` for the whole job.

## Share a limit across requests

Create one `new MemoryBudget(bytes)` from `purejsimage/convert` outside the handler.
Pass it as `memoryBudget`. Calls wait in order and release space on completion or failure.
Cancellation removes a waiter. If you set both limits, the smaller applies.
Allow space for queued requests and results you keep after the call.

## When to stop

`managedMemory.status` describes the requested destination. With `fits`, the upper bound in
`requiredBytes` fits. A damaged file, a failed write or a color profile hidden after the
first scan of a progressive JPEG can still stop the job. Discard partial output on failure.

On failure, `error.details` can show the `stage`, `limit`, `unit` and `allowed` amount.
For a file size search, `smallest` gives the smallest trial.

- For `over` (`LIMIT_EXCEEDED`), check `details.required` and the offered alternatives.
  Before header inspection the required size may be unknown.
- For `unknown` (`UNSUPPORTED_OPERATION`), stop and report `reason`. A partial count
  cannot prove the job fits. For `details.missing`, see [host requirements](https://purejsimage.com/guides/isolates/#globals).
- On a sink error check `error.details?.bytesWritten`. A refusal writes zero bytes.
  Your own source or sink errors can lack a count. Count completed writes yourself.
  The sink gets one `abort`. Keep the limit on retry.

The Node CLI writes to a sink with `--max-managed-bytes`, so it cannot also use
`--verify`. Use a new output name.
Remove `--explain` to write only if `plan.managedMemory.status` is `fits`.

```sh
npx purejsimage convert geyser.jpg new.jpg --width 800 --quality 80 --max-managed-bytes 8388608 --explain
```

## Choose a host

Allow space for source storage, sink queues, JavaScript objects and runtime buffers.
Cap uploads before reading them. Measure peak resident memory (RSS) for cold,
warm and concurrent calls. If only concurrent jobs fail, run fewer at once.

In [local tests](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/aws-lambda/README.md),
compare RSS and the Linux cgroup peak separately. Lambda gives more CPU with more memory.

<!-- numbers: lambda-results.json -->
On AWS Lambda, start at 256 MB. In [our x86_64 trials](https://purejsimage.com/benchmarks/memory/#lambda)
with Node.js 24 and `c46713f30` the warm thumbnail took 2202 ms there and 322 ms at 1769 MB.
At 128 MB it took 3363 ms and used up to 118 MiB.
Import `purejsimage/convert` for thumbnails. Install the package and mark it external if you
bundle your code. At 256 MB the thumbnail peaked at 148 MiB installed and 200 MiB in one file.

## Which limit applies?

The defaults below apply to conversion unless another API is named. A MiB is 1,048,576 bytes.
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
