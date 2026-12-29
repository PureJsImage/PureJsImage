# Will this image job fit?

## Quick Answer

Start with the thumbnail you want. Set `maxManagedBytes` to limit the buffers for one conversion.
If collecting the file costs too much, a sink can write the same bytes as they arrive.

## Resize an upload

The memory option needs version 0.33.0 or newer. With Node.js 26, run `npm install purejsimage`
in a fresh folder and check `npm ls purejsimage`. If npm still has an older version,
run `npm pack ./.tmp/package` in a built checkout. Copy the archive into your folder
as `purejsimage.tgz` and run `npm install ./purejsimage.tgz`.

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

Expect `Same file? true`. This check keeps both files in memory. If you always write to
storage, pass a sink on the first call. Ask `explainConvert` about `sink` first and open the file
only for `fits`. `createWriteStream` makes the file at once, so a refused call leaves it empty and
the next try with `wx` fails with `EEXIST`. In your own sink, wait for each write and discard
the chunk. Keeping chunks in an array moves the cost to your application.

The [shared example](https://github.com/PureJsImage/PureJsImage/tree/main/examples/image-memory)
uses one function in `thumbnail.ts`. Copy it and one adapter into your project.
Run `npm pkg set type=module` if you used `npm init`. Without it Node.js refuses the files.

- In Node or Lambda, `node.ts` exports `savePhoto(file, path)`. Supply upload bytes and a
  fresh private path. An existing file would be overwritten.
- In a Worker, `worker.ts` exports `savePhoto(file, output)`. Supply upload bytes and a
  writable stream to storage. If using a response stream, read it while the job runs.

## Which resizes have a bound?

Use a file, bytes or a source you control. A URL adds a cache. Crops and `accept` have no bound here.
The new pairs, shared limits and stream input need a version after 0.33.0.

- **JPEG to JPEG** covers smaller baseline and progressive photos, ICC profiles and EXIF rotation.
- **PNG to PNG or JPEG** covers RGB, RGBA, palette and gray up to 8 bits per sample.
  Use a smaller size with `inside` or `fill`. Use a still PNG without interlacing, an ICC profile
  or rotation. JPEG fills transparency with white or your `background`. For PNG output, leave
  out the background and file limit. The current check requires both `DecompressionStream` and
  `CompressionStream`.
- **JPEG output with a file limit** counts the best file and the current trial even with a sink.
  Each trial reads the picture again. With `inside`, the bound covers smaller sizes too.
  The first output width plus height must be at most 8192 pixels. For a large original,
  set `width: 800` before asking for `maxBytes` or `maxBase64Bytes`.

### How many bytes?

These are `managedMemory.requiredBytes` for an 800 pixel wide output to a sink.
The inputs came from the geyser photo above. Sharp resized it with `fit: 'fill'`,
then wrote JPEG at quality 88 or PNG with alpha 0.6 and compression level 1.
The JPEG outputs used quality 80 and the PNG inputs used `background: '#b06312'` for JPEG.
The two rows with a file limit use `maxBytes: 50000` and `fit: 'inside'`.

| Job | 4000 × 3000 input | 6000 × 4000 input |
| --- | ---: | ---: |
| JPEG to JPEG | 5,062,395 | 5,168,737 |
| PNG to PNG | 8,642,790 | 8,578,282 |
| PNG to JPEG | 5,519,896 | 5,757,038 |
| JPEG to JPEG with a file limit | 5,162,496 | 5,454,882 |
| PNG to JPEG with a file limit | 8,479,005 | 9,532,083 |

Read `managedMemory.buffers` for file probes, read buffers, metadata, codec storage,
resize filters, rows and collection. A memory limit never lowers quality or size.

## Several sizes under one limit

Pass the same named recipes and `maxManagedBytes` to `explainConvertMany` and `convertMany`
from `purejsimage/convert`. The limit includes files kept from earlier passes.
Read `plan.strategy.passes` for the output names, JPEG scales and retained buffers.
The planner tries the fewest passes first, then the lowest peak. For the 4000 × 3000 JPEG
above, collecting JPEG widths 800, 400 and 200 takes 12,385,357 bytes in one pass
or 9,098,587 bytes in two. A byte below the minimum stops the job before encoding.

## Share a limit across requests

Create one `MemoryBudget` outside the handler. Calls wait in order for room to inspect
headers and then to run. A job stops when the planner finds no bound or a bound above
the limit. Cancelling a waiter removes it from the queue. A finished or failed call gives
back its reservation. If you also set `maxManagedBytes`, the smaller limit applies.

```js
import { convert, MemoryBudget } from 'purejsimage/convert'

const memoryBudget = new MemoryBudget(32 * 1024 * 1024)
export async function thumbnail(request) {
  const inputBytes = Number(request.headers.get('content-length'))
  if (!request.body || !inputBytes) return new Response(null, { status: 411 })
  const { bytes } = await convert(request.body, { format: 'jpeg', width: 800 }, {
    inputBytes, memoryBudget, signal: request.signal
  })
  return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
}
```

This example expects a baseline JPEG. Limit upload sizes at the server too.
The pool counts library buffers until the call settles. Allow extra space for responses
you keep, waiting requests, the host's stream queues and garbage collection.

## When to stop

`managedMemory.status` describes the requested destination. With `fits`, the upper bound in
`requiredBytes` fits. A damaged file, a failed write or a color profile hidden after the
first scan of a progressive JPEG can still stop the job. Discard partial output on failure.

With `maxManagedBytes` and a sink, `error.details?.bytesWritten` counts the bytes sent to the
sink. It is zero for a refusal before writing. A later failure, such as a PNG that outgrows its
reservation, can leave bytes there. When your own sink or source throws, you get your error
back without a count, so count finished writes yourself. A failed read can also be the `cause`
of a library error. `convert` calls `abort` once and keeps the first error.

- For `over` (`LIMIT_EXCEEDED`) with no alternative, report `details.required` in bytes. If even a sink
  exceeds the limit, this is the sink bound. A refusal before reading headers can omit it.
  Use `explainConvert` or the CLI flag `--explain` to see the full plan.
- For `unknown` (`UNSUPPORTED_OPERATION`), report `reason` and stop. There is no
  `requiredBytes`. A partial count cannot prove the job fits.
- If `details.missing` names a global, supply that API in the host before loading the module
  or move the job to a host that provides it. For example, expose the host's `TextDecoder` to the isolate.
  See [isolate requirements](https://purejsimage.com/guides/isolates/#globals).
- Ask before changing dimensions, quality or the memory limit. Never drop the limit on retry.

The Node CLI already writes to a sink with `--max-managed-bytes`. Use a new output name.
Remove `--explain` to write only if `plan.managedMemory.status` is `fits`.

```sh
npx purejsimage convert geyser.jpg new.jpg --width 800 --quality 80 --max-managed-bytes 8388608 --explain
```

## Choose a host

The process also needs space for upload and source storage, sink queues, JavaScript objects
and code, runtime buffers such as those inside `CompressionStream`, and concurrent calls. Cap uploads before reading them. Measure peak
resident memory (RSS) on your host with one cold call, repeated calls and concurrent uploads.
If only concurrent jobs fail, run fewer at once. If one job still fails and the requested
output must stay the same, test a larger host.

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
