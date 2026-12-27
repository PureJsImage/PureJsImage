# Run the Dynamic Worker benchmark

Use Linux and Node.js 26. From the repository root, build the checkout and install the tools
in the [example](../../examples/cloudflare-dynamic-worker).

```sh
npm run build
npm ci --prefix examples/cloudflare-dynamic-worker
npx tsc -p benchmark/isolates
node benchmark/isolates/run.mts
```

For one job append `empty`, `thumbnail`, `page`, `cite` or `plane`. Let the run finish before
rebuilding. It reads the built package as it goes. The full run starts 189 local workerd processes
in sequence. Each of seven rounds uses a fresh process for each of three measurements per design.
The empty control runs in just one design. The order of the two designs alternates.

- `load` measures a request with the same agent code and a one-byte input. The agent loads
  the module or asks the binding for the size. It returns `ok` without running the job.
- `time` measures the complete request through the last response byte. Both arrays hold
  cold wall time, cold CPU, warm wall time and warm CPU in ms. The host is running already.
  The first request creates the agent with `get`. The second reuses the same ID and code.
  CPU includes all workerd threads, measured with Linux process ticks. A tick here was 10 ms.
- `memory` holds the largest observed heap plus backing storage in MB for the host and agent.
  The inspector attaches after the one-byte request. It samples before and after the job and
  pauses after about 2 MB of typed array allocations. It can miss short peaks, native memory
  and allocations during module loading. Inspector pauses stay out of the timing runs.

The final rows give medians and ranges. The columns after the design are cold and warm load,
cold and warm total time, cold and warm CPU, host MB and agent MB.

## Check the answers

Every run compares the whole response with the first checked response. Pictures also have pinned
SHA-256 hashes in [run.mts](run.mts). If one changes, look at the picture before updating the hash.
The inputs and their hashes are printed at the start of each group.

- The JPEG in `benchmark/agent-tasks/inputs` is 6,000 by 4,000 pixels. Its thumbnail is 800 by
  533. The normalized root mean square error against ImageMagick `-resize 800x` was 0.0200.
- [sample.ts](../../examples/cloudflare-dynamic-worker/sample.ts) makes the 200 by 100 point PDF.
  The page at width 800 is 800 by 400. Its error against `pdftoppm -scale-to 800 -png` was
  0.0890. The PDF omits Helvetica and the answer reports the replacement. `pdftotext -layout`
  put 23.4 in the 5.8 GHz row under Power (dBm). The test checks those words and the picture.
- [inputs.mts](inputs.mts) makes a TIFF of 24 grayscale planes of 2,048 by 2,048, one Deflate
  strip per plane. The second repeats samples 1 through 128. ImageMagick gave the same mean,
  64.5. The job sums the red bytes after decoding that plane as RGBA.

See the [measurements](../../docs/isolates.md) and limits before using the numbers.

## Bare context

From a built checkout with the example tools installed, run this with Node.js 26.

```sh
npx tsc -p benchmark/isolates
node --experimental-vm-modules benchmark/isolates/bare.mts
```

[The test](bare.mts) builds each module from the checkout. It compares the answer and every
picture byte with the same browser module running in Node.js. Each job gets a fresh worker with
128 MB for old objects and a 15 second watchdog in the parent. Two workers can run at once.
A fresh context for each omission checks the error code and the name of the missing global.
For the command module it runs `inspect`, `text` and `view` on the sample PDF. A command can
return an error on standard error. A failed conversion step gives a StepError, a kind of ImageError.

The test removes console, Intl and WebAssembly. It creates the input array inside the context. The host
queues one immediate before the job. A job that finishes before that callback has needed only
microtasks. This tests the Node stream implementations. A different host can schedule streams
differently. See [the table](../../docs/isolates.md#a-host-with-only-javascript).

## Try another host

These are proposed smoke tests. Neither host has been installed or tested here. After approval,
use a separate empty directory for the host packages. Keep the example tools in the checkout.
Start at the repository root with the checkout built. Make a single script for a host that
cannot import modules. The checkout's JPEG job needs no browser globals.

```sh
export ROOT="$PWD"
mkdir -p "$TMPDIR/isolate-hosts"
cd "$TMPDIR/isolate-hosts"
node "$ROOT/examples/cloudflare-dynamic-worker/module.ts" thumbnail image.mjs --checkout
"$ROOT/node_modules/.bin/esbuild" image.mjs --bundle --format=iife --global-name=image --outfile=job.js
node --input-type=module <<'JS'
import { appendFileSync, readFileSync } from 'node:fs'
const file = readFileSync(process.env.ROOT + '/benchmark/agent-tasks/inputs/geyser.jpg')
appendFileSync('job.js', `\nimage.run(new Uint8Array([${file.join(',')}])).then(r => r.pictures[0])`)
JS
```

The large array literal only carries this test input into the other engine. In an application
pass the bytes separately. For isolated-vm, check the whole JPEG against the pinned hash.

```sh
npm install --no-save isolated-vm
timeout 30s node --no-node-snapshot --input-type=module <<'JS'
import ivm from 'isolated-vm'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const isolate = new ivm.Isolate({ memoryLimit: 128 })
try {
  const context = await isolate.createContext()
  const bytes = await context.eval(readFileSync('job.js', 'utf8'), {
    timeout: 15000, promise: true, copy: true
  })
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '903e780be1e0e875bcbf7c98760c886544d91f15765ef13a65694bfe5bc342c9')
  console.log('JPEG matched')
} finally {
  isolate.dispose()
}
JS
```

For secure-exec, check the installed version's NodeRuntime constructor and driver exports
before running this candidate. Look for a JPEG of 83,318 bytes starting with 255 and 216.

```sh
npm install --no-save secure-exec
timeout 30s node --input-type=module <<'JS'
import { NodeRuntime, createNodeDriver, createNodeRuntimeDriverFactory } from 'secure-exec'
import { readFileSync } from 'node:fs'
const runtime = new NodeRuntime({
  systemDriver: createNodeDriver(),
  runtimeDriverFactory: createNodeRuntimeDriverFactory()
})
try {
  const source = readFileSync('job.js', 'utf8')
  console.log(await runtime.exec(source + '.then(b => console.log(b.length, b[0], b[1]))'))
} finally {
  await runtime.dispose()
}
JS
```

Record the engine and package versions, which globals it supplies, the result and the first
error. Passing the JPEG alone leaves the stream jobs open.
