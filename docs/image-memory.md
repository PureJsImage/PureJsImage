# Will this image job fit?

## Quick Answer

Start with the thumbnail you want. Set `maxManagedBytes` to limit the buffers for one conversion.
If collecting the file costs too much, a sink can write the same bytes as they arrive.

## Resize an upload

The memory option needs a version after 0.32.0. With Node.js 26, run `npm install purejsimage`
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

Use a file, bytes or a source you control. A URL adds a cache. Crops, `accept` and jobs
without a resize have no bound here.

- **JPEG to JPEG** covers smaller baseline and progressive photos, including ICC profiles
  and EXIF rotation. For `maxBytes` or `maxBase64Bytes`, set both dimensions and use
  `cover`, `contain` or `fill`. Each quality trial decodes again and counts both the current
  and best files, even with a sink. The default `inside` can try smaller sizes, so its
  bound with a file limit is unknown.
- **PNG to PNG** covers RGB, RGBA, palette and gray with or without alpha, up to 8 bits
  per sample. Use a smaller size with `inside` or `fill`, with no interlacing, ICC profile,
  animation, rotation, background or file limit. The bound needs `CompressionStream` and
  `DecompressionStream`. Try the shared helper with a PNG upload and a PNG sink.
  Call `thumbnail(file, sink, maxManagedBytes, { format: 'png', width: 480 })`.

Read `managedMemory.buffers` for the breakdown. The bound counts file probes, read buffers,
metadata, decoder and encoder storage, resize filters, rows and collection. A memory limit never lowers quality or size.

## When to stop

`managedMemory.status` describes the requested destination. With `fits`, the upper bound in
`requiredBytes` fits. A damaged file, a failed write or a color profile hidden after the
first scan of a progressive JPEG can still stop the job. Discard partial output on failure.

With `maxManagedBytes` and a sink, every `ImageError` from `convert` includes the number of
bytes sent to the sink. Check `error.details?.bytesWritten`. A refusal before writing gives
zero. A later failure, such as compressed PNG output exceeding its reservation, can leave
bytes in the sink. If your sink or source throws, its own error stays unchanged. A read
failure can appear as the cause of a library error. Count completed writes yourself if
the error has no count. If the sink is still open, `convert` calls `abort` once and keeps
the first error even if `abort` fails.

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

Follow the [local Lambda setup](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/aws-lambda/README.md)
to prepare the pack and gradient. From the checkout run three trials per tier in a fresh folder.

```sh
node benchmark/aws-lambda/local.ts "$TMPDIR/$pack" \
  benchmark/corpus/files/rgba-gradient-4000x3000.png "$TMPDIR/local" 3
```

Compare process RSS and the Linux cgroup peak separately. These local runs cannot establish
an AWS Lambda tier. [Try the photo](https://purejsimage.com/tools/image-memory-calculator/#live)
or [compare runtimes](https://purejsimage.com/benchmarks/memory/).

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
| Simultaneous calls | No shared limit | The application chooses how many conversions to start together. Allow space for each. |
