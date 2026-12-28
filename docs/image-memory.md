# Will this image job fit?

## Quick Answer

Start with the thumbnail you want. Set `maxManagedBytes` to limit the buffers for one conversion.
If collecting the file costs too much, a sink can write the same bytes as they arrive.

## Resize an upload

The memory option is unreleased and needs a version after 0.32.0. Use Node.js 26.
In a built checkout run `npm pack ./.tmp/package`. Copy the archive to a fresh folder
as `purejsimage.tgz` and run `npm install ./purejsimage.tgz` there.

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

Try 8 MiB. Read both plans from the headers. The default destination, `collect`, includes
space to assemble the entire result. Its upper bound can be much larger than the finished file.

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
console.log('Same file?', saved.equals(ordinary.bytes))
```

Expect `Same file? true`. This check keeps both files in memory. If you always write to
storage, pass a sink on the first call. Wait for each write and discard the chunk.
Keeping chunks in an array moves the cost to your application.

The [shared example](https://github.com/PureJsImage/PureJsImage/tree/main/examples/image-memory)
uses one function in `thumbnail.ts`. Copy it and one adapter into your project.

- In Node or Lambda, `node.ts` exports `savePhoto(file, path)`. Supply upload bytes and a
  fresh private path. An existing file would be overwritten.
- In a Worker, `worker.ts` exports `savePhoto(file, output)`. Supply upload bytes and a
  writable stream to storage. If using a response stream, read it while the job runs.

## When to stop

The current bound covers baseline and progressive JPEG resized to a smaller JPEG.

- For `over` with no suitable alternative, report `details.required` in bytes. If even a sink
  exceeds the limit, this is the sink bound. A refusal before reading headers can omit it.
  Use `explainConvert` to see the full plan.
- For `unknown`, report `reason` and stop. A partial count cannot prove the job fits.
  A crop or a choice of output formats can give this result.
- If `details.missing` names a global, supply that API in the host before loading the module
  or move the job to a host that provides it. For example, expose the host's `TextDecoder` to the isolate.
  See [isolate requirements](https://purejsimage.com/guides/isolates/#globals).
- Ask before changing dimensions, quality or the memory limit. Never drop the limit on retry.

The Node CLI already writes to a sink with `--max-managed-bytes`. Use a new output name.
Remove `--explain` to write only if `plan.managedMemory.status` is `fits`.

```sh
npx purejsimage convert \
  geyser.jpg new.jpg \
  --width 800 --quality 80 \
  --max-managed-bytes 8388608 --explain
```

## Choose a host

Allow for the upload, sink queues, JavaScript objects and code, runtime buffers such as those
inside `CompressionStream`, and concurrent calls. Cap uploads before reading them. Measure peak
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
