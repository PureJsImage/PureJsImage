# Compare image jobs on local runtimes

## Quick Answer

Use Node.js 26 and a built checkout. Run these commands from the root. The last command checks
the same PDF citation with the library in an agent and behind a host binding. It needs no account.

```sh
npm ci
npm ci --prefix examples/cloudflare-dynamic-worker
npm run build
npm run bench:isolates -- --jobs cite --modes agent,binding
```

Build again after editing the library. Keep the build unchanged through the run. Each command
prints the result path. By default it makes a new folder in the system temporary directory. Set
`TMPDIR` to keep these folders together. Use a new file name for each `--out` and export.

## Choose the work

```sh
npm run bench:isolates -- --smoke
npm run bench:isolates -- --jobs thumbnail --modes node --calls 1 --no-instrument
npm run bench:isolates -- --jobs page --modes all --trials 3 --calls 3
run=$(mktemp -d)
npm run bench:isolates -- --full --out "$run/local.json"
npm run bench:isolates -- --report "$run/local.json" --csv "$run/local.csv" --site "$run/site.json"
npm run bench:isolates -- --stress
npm run bench:isolates -- --stress --modes agent
```

The default is one Node thumbnail trial with two calls. Smoke runs a one-byte control once.
Full runs `empty,thumbnail,page,cite,plane` in all modes. Use comma lists to narrow either axis.
The first call counts toward `--calls`. Each trial starts a fresh process. The three workerd
modes also get a fresh process for one inspector call unless you set `--no-instrument`.
The short run helps check changes. Use the seven rounds below for the full Dynamic Worker study.

| Mode | What runs |
| --- | --- |
| node | Browser ESM bundle in Node |
| node-public | Same job with public package imports resolved by Node |
| deno, bun | Browser bundle in the installed Deno 2 or Bun 1 |
| direct | A local Worker that imports the job |
| agent | A Dynamic Worker that imports the job |
| binding | A Dynamic Worker that calls the job on its host |
| bare, isolated-vm, chromium-page, chromium-worker, firefox, webkit, cgroup | Separate host adapters when present |

The example install supplies Miniflare and workerd. Use Linux with procps and getconf for
process counters. Allow local loopback for workerd. Missing optional tools give an untested row.
Each trial clears inherited Node, Bun, Deno, V8, JavaScriptCore and thread pool settings,
disables the Node compile cache and gives Deno a fresh cache directory.
Set `DENO_BIN` if it is outside PATH.
Deno restricts access to Linux process memory even with read permission. The runner leaves it
blank. Use `node` from the desired installation to run `benchmark/isolates/matrix.mts` directly
for other Node versions.

## Optional jobs

Name these jobs explicitly. Both `--full` and `--jobs all` keep the five original jobs.
Except for the Node PNG sink and `webp-wasm`, these jobs run on Node, Deno, Bun and the three local workerd modes. The separate
host adapters accept only the original jobs. Their other rows say skipped.

```sh
npm run bench:isolates -- --jobs progressive,exif-rotated,png-alpha,png-interlaced
npm run bench:isolates -- --jobs thumbnail,thumbnail-sink,tiled-roi,high-depth
npm run bench:isolates -- --jobs webp,webp-wasm --modes node-public --trials 5 --calls 3
node benchmark/isolates/references.mts
```

`measurements.readBytes` counts the bytes returned by source reads during the last call,
including repeated reads. The fixture is already in memory. For the GIF, the animation
API takes the whole file. The 4K pair has a four-byte length prefix outside the two readers.

| Job | Input and check |
| --- | --- |
| inspect-large | Read the dimensions of the 6,000 by 4,000 geyser JPEG. Fail on a full read. |
| progressive, exif-rotated | Sharp makes a 3,000 px progressive photo and a 1,800 px photo with orientation 6. Check the 512 px JPEGs against Sharp. |
| png-alpha, png-interlaced | The same 3,072 by 2,048 pattern with four alpha levels. Check all pixels against ImageMagick with `-sample 384x256!`. |
| thumbnail-sink | Count and checksum chunks as they arrive. The reference script checks the collected JPEG and the same checksum. |
| scan-page | Render a PDF with a scan of a 1904 title page. Compare with Sharp at 637 by 978 pixels. |
| filing | Read the BNSF row and draw its crop on page 55 of a 150-page annual report. |
| ambiguous | Ask for 23.4 on page 2. Check the unclear result, both fan and speed labels and the 737 by 118 PNG crop. |
| report-rows | Read page 2 of the fans report once. Look up 18 values and both matches for 23.4 W. Check against `pdftotext -layout`. |
| figure | Draw the box of Figure 1 on page 1. Check the pixels after comparing with `pdftoppm -r 72 -x 60 -y 264 -W 480 -H 162`. |
| stack-plane | Sum red samples of the second plane in the reference stack. |
| tiled-roi, high-depth | Read 64 or 512 px squares of a generated 4,096 px tiled Gray16 TIFF. Check count, sum and maximum from the sample formula. The small crop must read less than the file. |
| webp, frame | Resize the portrait to a 256 px JPEG. Check the fifth frame of the box GIF against ImageMagick with `-coalesce`. |
| webp-wasm | The `webp` job with `purejsimage/accelerators/wasm/webp`. It must give the same JPEG. It runs only in `node-public`, because the accelerator reads its `.wasm` file beside the installed module. The first call includes that. A run without WASM fails. |
| compare-4k | Resize both settings screenshots to 3,840 by 2,160 and check the edited verdict. |
| model-prep | Prepare a 768 by 512 JPEG under 100,000 bytes. |

The JPEG reference script checks dimensions and a normalized RMS error under 0.03.
The runner checks pinned bytes on every call. See [the original input credits](../agent-tasks/README.md)
for the geyser, portrait and GIF. The report and screenshots come from the website demos.
[The generator](pictures.mts) uses the locked Sharp and Node zlib. If a fixture hash changes,
check these versions and the picture before changing the pin.

The `frame` job has no accelerated version. The GIF decoder has no accelerator, and
`openWebpAnimation` does not accept one.

For document jobs `pageOperations` counts completed public text, draw or citation calls.
It does not count the PDF interpreter steps. For `tiled-roi` the preview checks every
RGB channel against the Gray16 formula. Source reads must be (offset, length) in bytes
`(0,4) (0,4096) (309906,5198) (351488,5196)` in that order. These cover two header
reads and two adjacent pairs of compressed tiles. A change in read strategy needs review.

### Use the optional filing

Download [Berkshire Hathaway's 2024 report](https://www.berkshirehathaway.com/2024ar/2024ar.pdf)
for local verification. Set `PJI_FILING` to that PDF. The runner skips measurement without
the file. Check page 55 with `pdftotext -layout -f 55 -l 55 "$PJI_FILING" -`. Compare
the crop with `pdftoppm -f 55 -l 55 -r 72 -x 40 -y 147 -W 520 -H 25 -singlefile -png "$PJI_FILING" "$TMPDIR/row"`.
The three BNSF figures are 5,031, 5,087 and 5,946. The PDF stays outside the repository.
I found no redistribution grant for this report.

### Use the optional scan

The scan is page 0007 of Ernst Haeckel's [Kunstformen der Natur](https://archive.org/details/kunstformenderna00haec)
(1904, University of Illinois and Biodiversity Heritage Library). The public
[corpus manifest](https://codec-corpus.r2.imazen.org/imazen-26-unprocessed/6800-ia-scans-manuscript-text/MANIFEST.tsv)
lists it as public domain. Use the 2,223,566 byte PNG from that manifest. An earlier copy
with the same name has a different hash. The runner checks the SHA-256 digest and adds
three white rows before wrapping the JPEG in a one-page PDF. The reference script resizes
the padded PNG directly. Without `PJI_SCAN_PNG`, the runner marks the job untested.

```sh
export PJI_SCAN_PNG="$TMPDIR/haeckel.png"
curl -fsS https://codec-corpus.r2.imazen.org/imazen-26-unprocessed/6800-ia-scans-manuscript-text/6800_scans-text_haeckel-de-title_p0007_2548x3909.png -o "$PJI_SCAN_PNG"
npm run bench:isolates -- --jobs scan-page
node benchmark/isolates/references.mts
```

## Compare builds

```sh
npm run bench:isolates -- --package "$TMPDIR/release.tgz" --label release --modes node,node-public
npm run bench:isolates -- --baseline "$TMPDIR/purejsimage-0.32.0.tgz" --checkout . \
  --jobs thumbnail,thumbnail-sink,cite --modes node --trials 7 --calls 3 --out "$TMPDIR/paired.json"
```

Use trusted local packages and checkouts. The controller extracts a tarball with tar and never
installs it. It records the archive SHA-256 or a fingerprint of the checkout package and built
modules. It rejects sources newer than the build. The cache key includes the built files, job
source, bundler version and preparation code. Each cell verifies the fixture and bundle hashes.
Browser jobs must resolve inside the chosen dist directory and have no external imports.
In `node-public`, Node resolves public exports through a temporary `node_modules/purejsimage`
symlink. With `--checkout` it points to the built checkout. With `--package` or for the
`--baseline` side of a pair it points to the extracted archive. The bundle size covers
only the job script.
Run on an idle machine. With `--baseline` the default is seven trials. The order of modes and
of the two builds reverses on even trials.

The second table compares the baseline (before) and candidate (after). Each line shows a
median and the minimum and maximum. Only successful pairs with the same input, runtime,
operation, call count, limits and check contribute. See the first table for failures.
The warm value for each trial is the median after the first call. The delta is calculated
within each pair before taking the median. A `~` marks a difference within the observed
noise when the range of paired differences includes zero. This rule does not test statistical
significance. A `<5` means fewer than five pairs supplied that metric.

## Read a result

The JSON follows [the version 1 reader](result.ts). Each completed pass replaces the file
atomically. Compare the row count with `configuration.planned` after an interruption.
`--report` reads a saved file without starting jobs. CSV keeps one row per pass.
`--site` writes the validated matrix as JSON for the website. Select the jobs and modes you
need before recording a small file. [This example](example.json) shows the shape with pilot data.
[The citation sample](site.json) holds one local run of the two designs. It shows how to read
a result. Repeat the measurement before drawing conclusions. Keep raw runs outside the checkout.

The controller starts `hosts/MODE.mts` or the shared `hosts/run.mts` with four arguments,
`MODE JOB CALLS PASS`. The folder in `PJI_ASSETS` contains `JOB.mjs` and `JOB.bin`.
Set `PJI_ISOLATED_VM` to the separately installed package. The controller sets `PJI_LIMIT_MB`
to 16, 32, 64 and 128 for isolated-vm and 128, 256, 512 and 1024 for cgroup.
These limits cover different resources.

Return one JSON object on the last line of standard output. Include `timing`, `memory`,
`versions` and a `checks` array with one SHA-256 digest per call. Hash the JSON of the answer,
then the JPEG bytes or the text `WIDTHxHEIGHT:` followed by the decoded PNG pixels in RGBA order.
[The answer checks](check.mts) pin the full answer, including the version in a citation.
Review changes before updating a digest. On failure return an `error` object with
`code`, `message` and optionally `missing`.
An adapter can also return `measurements`, the time of its split call in `afterMs` and a reason
in `unavailable.splitMs`.

Exit 1 means an unexpected outcome, wrong output or incomplete report. Exit 2 means a setup
or argument error. A signal gives `killed` with the signal name. It cannot establish the cause.
Missing capabilities fail unless explicitly expected for that host and job. The runner continues
with independent cells. The table shows medians with ranges, grouped by status. A dash means
unavailable. Inspect each row for the reason. Bytes are integers. One MiB is 1,048,576 bytes.

- Node, Deno and Bun time the module import and the job separately. Input reading and answer
  checks are outside those times. Worker times cover the request through the last response
  byte, including upload, agent creation on first use, base64 and response transfer.
  Workerd is already running. The control measures request overhead with almost no payload.
  Calls per second use the sum of the measured durations. CPU ms cover all calls in a pass
  where available. Workerd uses Linux process ticks across its threads.
- Process peak RSS is Linux VmHWM through the last checked call. It includes startup. For
  server runtimes it includes the checker. For Workers it covers workerd alone. Idle and
  after-call RSS are snapshots. Host and guest samples use separate inspector sessions.
  Each reports V8 heap plus backing storage before, during and after one call. Their peaks
  can occur at different times. Never add them or interpret them as a memory limit.
  See the sampling gaps below. No managed allocation estimate is inferred from RSS.
- Each call checks the JPEG digest, decoded PNG dimensions and RGBA with pngjs, the TIFF sum
  or the control answer. Citation checks also require the value, row and heading. The PNG
  encoders can write different compressed bytes. Picture sizes refer to the last checked call.
- Stress uses one Node process and one JPEG library. After the first resize it runs 50 warm
  resizes with a large photo among small ones. It also checks a truncated input and cancellation
  during a read. A second read overlaps the cancelled call and must still succeed. After
  recovery it runs 100 sequential pictures and groups of 1, 2 and 4 with
  independent inputs, signals and outputs. It counts simultaneous pending reads. Synchronous
  computation still shares one thread. Memory and active resource counts follow a turn of
  the event loop and an explicit GC request. These readings cannot prove absence of leaks.
- Agent stress runs the same series through the example's private stress session. Each isolate
  makes a UUID at first use. The runner checks the host and agent IDs, each request number
  and each output. Each call has its own abort controller. The agent holds the first read until
  the group has entered. Four reads stay open for another 100 ms so the client can check that
  a fifth upload gets HTTP 429. This wait counts in the stress times. The requests overlap
  while waiting. JPEG computation runs serially on one thread in the agent.
  The four-request limit applies to that host isolate. A slot covers upload and response
  collection. The client checks for zero active requests between stages and samples workerd
  RSS without forcing collection.

## Run the seven-round Dynamic Worker benchmark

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

[The test](bare.mts) runs the same browser module in a bare context and in Node.js.
It compares the JSON answers, command output and JPEG bytes exactly. For PNG it compares
the width, height and decoded RGBA pixels. It also checks the PNG bytes when both runs
use Node's `CompressionStream`.

At `3dc11b73c` on Linux with Node.js 26.15.1, the [sample PDF](../../examples/cloudflare-dynamic-worker/sample.ts)
gave the same citation and 279 × 45 crop in both runs. The JavaScript compressor wrote
2,474 bytes in the bare context. Node's compressor wrote 2,449.

Each job gets a fresh worker with
128 MB for old objects and a 15 second watchdog in the parent. Two workers can run at once.
A fresh context for each omission checks the error code and the name of the missing global.
For the command module it runs `inspect`, `text` and `view` on the sample PDF. A command can
return an error on standard error. A failed conversion step gives a StepError, a kind of ImageError.

The test removes console, Intl and WebAssembly. It creates the input array inside the context. The host
queues one immediate before the job. A job that finishes before that callback has needed only
microtasks. This tests the Node stream implementations. A different host can schedule streams
differently. See [the table](../../docs/isolates.md#a-host-with-only-javascript).

## Try another host

The standalone JPEG scripts below are proposals. The [matrix](#choose-the-work) already ran
all five jobs in isolated-vm 7.0.3 using [its own adapter](hosts/isolated.ts).
At `91baba655` on Linux, the citation and TIFF plane failed at 16 MB. All five jobs passed
at 32, 64 and 128 MB. We have no result for secure-exec.

At `661d46ff8` on Linux, the five browser bundles also gave the right answers in GJS 1.88.0, the
JavaScript host of GNOME. It uses the engine of Firefox and has no CompressionStream,
DecompressionStream, Blob or AbortController.

After approval, use a separate empty directory for the host packages. Keep the example tools in the checkout.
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
    'b644bf9ddbc0aaf52de66fc948a63cc075d098e911c47037b1865cb662d3aa9d')
  console.log('JPEG matched')
} finally {
  isolate.dispose()
}
JS
```

For secure-exec, check the installed version's NodeRuntime constructor and driver exports
before running this candidate. Look for a JPEG of 84,236 bytes starting with 255 and 216.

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

## Compare imports and sample managed buffers

Run the four photo jobs once with the narrow codec imports and once with the
browser convenience functions. The runner checks the same dimensions and JPEG
digests in both cases. The PNG sink hashes each chunk as it arrives. After the
timed calls it compares every digest with a collected file from the same runtime
and checks its decoded pixels. That extra conversion is outside the RSS reading.

```sh
photos=inspect-large,thumbnail,progressive,exif-rotated
npm run bench:isolates -- --jobs "$photos"
npm run bench:isolates -- --convenience --jobs "$photos"
outputs=thumbnail,thumbnail-sink,png-alpha,png-alpha-sink
npm run bench:isolates -- --convenience --jobs "$outputs"
npm run bench:isolates -- --managed --jobs "$outputs"
```

These options and the PNG sink use Node. The separate managed pass forces
garbage collection. It records no times. It calls `explainConvert` for the
destination, then passes the exact reservation as `maxManagedBytes`. A fresh
process wraps typed array and ArrayBuffer constructors for one conversion.
It counts each observed backing store once and excludes the original input.
At the first 16 reads, each sink write and return, it waits a turn, requests GC
and sums the live stores through weak references. `managedSampleBytes` is the
largest sample. `managedRequiredBytes` is the reservation. Short-lived stores
between samples and allocations that bypass the constructors can be missed.
Runtime buffers exposed through views can be included. The sample cannot prove
an upper bound or predict process RSS.

## Check the binding with two callers

Run `node benchmark/isolates/workerd.mts --users`. The local example gives each upload
a fresh agent and a tool bound to a random host-side file ID. Two different agent modules
supply different display names. The host waits for both calls to enter, then returns only
the hash of the file to each caller. The test checks each exact reply including the name
and size. The names are test labels. The example does not authenticate callers.

Only `size()` and `run()` cross the binding. The former returns a byte count before use
and nothing after. The latter consumes the file once and rejects a second attempt.
In the citation job the host reads the PDF and returns the answer and picture bytes by
RPC. The agent encodes the bytes in base64. The host buffers up to 1 MB of response
before returning it. The client reads text and decodes the pictures for verification.
The upload, RPC result, text and decoded images may coexist. These copies are outside
the managed conversion reservation.

The full reference jobs now supply their own fallbacks. A missing API in isolated-vm
is unexpected. To inspect an interrupted run, use `--report FILE`. It prints the saved
row count and exits 1 for an incomplete round. Rows already saved remain readable.

In timing passes `adapterMs` includes process startup, calls, verification and shutdown.
It leaves out the split call below.
For workerd, `startupMs` ends at the first readiness response. `toHeadersMs` includes
upload, execution and the wait for response headers. `drainMs` covers reading the response
text after headers. These two values are sums over calls. Request and response sizes count
the last body before JSON decoding.

## Time the copies apart from the job

```sh
npm run bench:isolates -- --jobs empty,thumbnail,cite --trials 5 --calls 3 --no-instrument \
  --modes direct,agent,binding,bare,isolated-vm,chromium-page,chromium-worker,firefox,webkit
```

After the timed calls and the memory reading, these hosts run the job once more in three steps.
This split call does not count in `firstMs`, `warmMs`, `callsPerSecond`, CPU or RSS. Its answer
must match too. The table prints the medians as `in+run+out ms`. Find the values in `measurements`.

| Field | What it times |
| --- | --- |
| splitInMs | Bring the input into the guest. |
| splitRunMs | Run the job on that input. |
| splitOutMs | Bring the answer and the pictures back. |
| splitMs | All three steps on the runner's clock. The parts never add up to more. |
| splitFirstRunMs | Workerd only. The job alone in the first call of the split worker. |

| Host | In | Out |
| --- | --- | --- |
| direct, agent, binding | Upload, and in agent mode the copy to the agent. | Base64 and the response. In binding mode the job step holds the RPC that brings the picture to the agent. |
| bare | Copy into an array of the context. | `structuredClone` into the runner. The timed calls read the pictures without this copy. |
| isolated-vm | Copy into the isolate. | Copy out of the isolate. |
| chromium-page, chromium-worker, firefox, webkit | `fetch` of the input. | Base64 and the message to the runner. |

For browsers and `bare`, `firstMs` and `warmMs` hold only the job. For isolated-vm and workerd they
hold the copies too. Browser copies pass through Playwright. They show the cost of this runner.
Use the `empty` job for the fixed cost of the steps. Node, Deno, Bun and cgroup have no guest and
no split call. If the call fails, for example at a memory limit, `unavailable.splitMs` says why.

In workerd the host reads the whole upload before it starts the job. The guest can therefore take
the time before and after the job. A second worker does this in its second request, so the timed requests
keep their code and size. A Worker's clock may stand still during CPU work, so the guest waits for a
timer before it reads the end. The guest clock has a resolution of 1 ms. As a check, three requests
for the upload, the job and the answer were timed from outside. The photo job took 289 ms that way
and 286 ms by the guest clock (medians of 12 calls).

## Check the inputs

Print each input ID, byte count and complete SHA-256 pin from the runner. This also
covers the four examples on the runtime memory page and the two binding uploads.
The first-party generators use the [project license](../../LICENSE).

```sh
node --input-type=module <<'JS'
import { jobs } from './benchmark/isolates/check.mts'
import { description } from './benchmark/isolates/prepare.mts'
for (const job of jobs) {
  const { id, bytes, sha256 } = description(job)
  console.log(job, id, bytes, sha256)
}
JS
```

| ID | Source and permission |
| --- | --- |
| one-byte, sample-report | A zero byte and the [example's invented PDF](../../examples/cloudflare-dynamic-worker/sample.ts). MIT. The test crop and the site's citation image come from that PDF. |
| geyser, progressive, rotated | [Old Faithful](https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg), USGS Communications and Publishing, public domain. The [staged JPEG](../agent-tasks/README.md) uses quality 40. The generator resizes it and changes the JPEG scan or orientation. Stress reuses its first thumbnail and truncates a copy to 12 bytes. |
| portrait | [Brian Driscoll](https://commons.wikimedia.org/wiki/File:Acting_FBI_Director_Brian_Driscoll.webp), FBI, public domain. Unchanged 1600 × 2000 WebP. |
| box | [Box animation](https://commons.wikimedia.org/wiki/File:Square_box_accelerating_trial_animation_2.gif), Maschen, CC0 1.0. Unchanged 200 × 200 GIF. |
| deflate-stack, tiles, alpha, adam7 | Generated numeric patterns in [inputs.mts](inputs.mts) and [pictures.mts](pictures.mts). MIT. |
| fans | [Two-page fan report](../../scripts/cite-sample.ts). Original MIT text and graphics, Lato by Łukasz Dziedzic under SIL OFL 1.1. |
| screens | [Settings demo](../../scripts/compare-samples.ts), MIT. Two 800 × 520 screenshots scaled and padded to 4K. See [site credits](../../docs-astro/public/demo-data/app/SOURCES.md) for both demos. |
| haeckel | Public domain scan credited above. The runner pins the generated PDF and separately checks the source PNG. |
| filing | Berkshire Hathaway Inc., 2024 annual report, unchanged. External local file only. Redistribution terms unconfirmed. |

These additional files feed the runtime examples or fixture generators. The live calculator's
second JPEG comes from the [web-platform-tests contributors](../corpus/manifest.json), BSD 3-Clause.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| Haeckel PNG | 2223566 | `e36e9b0a0769ab467ad19f30e267944cc5746406c8dea143f1994d445b03b417` |
| settings-before.png | 63425 | `e0fb9f6302da34da315eb4adf819b1d71d1d901074938dc49350501f4bae35d3` |
| settings-after.png | 62608 | `56e6a66e2bb9cd52a5be286c7b19cc72ea2c06081fcfa68edb5d4ead63a5a415` |
| runtime-citation.png | 2449 | `2e148cf6c7ed63309c75fa068a09924f9fa125b8df35cfe2ab8ef9652892f786` |
| wpt-webcodecs-mozjpeg-yuv420.jpg | 1006 | `226671d7fcd032a237d7e195e936545f0b492628fd96b21e1b062ccbc40e2a6e` |

## Repeat with clean installations

Use a fresh directory for each archive and the locked dependencies in a clean checkout.
Set `TMPDIR` outside the checkout and `RELEASE` to the absolute path of the published
tarball. The example uses Node installations managed by nvm. The first check imports
the installed modules. The matrix then reads the same archives directly.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix examples/cloudflare-dynamic-worker --no-audit --no-fund
npm run build
run=$(mktemp -d "$TMPDIR/isolates.XXXXXX")
candidate="$run/$(npm pack ./.tmp/package --ignore-scripts --pack-destination "$run" --silent)"
for build in release candidate; do
  pack=$RELEASE
  if [ "$build" = candidate ]; then pack=$candidate; fi
  root="$run/$build"
  mkdir "$root"
  npm install --prefix "$root" --no-save --ignore-scripts --package-lock=false --offline --no-audit --no-fund "$pack"
  for version in 22.21.1 24.22.1 26.15.1; do
    bin="$HOME/.nvm/versions/node/v$version/bin/node"
    (cd "$root" && "$bin" --input-type=module <<'JS'
for (const name of ['browser','cite','pdf-pages','codecs/jpeg','codecs/tiff']) {
  const url = import.meta.resolve('purejsimage/' + name)
  if (!url.startsWith('file://' + process.cwd() + '/node_modules/purejsimage/dist/')) throw Error(url)
  await import(url)
  console.log(process.version, url)
}
JS
    )
    "$bin" benchmark/isolates/matrix.mts --package "$pack" --jobs thumbnail,page,cite,plane \
      --modes node,node-public --calls 1 --out "$run/$build-$version.json"
  done
done
npm run bench:isolates -- --smoke
npm run bench:isolates -- --jobs cite --modes agent,binding --site "$run/site.json"
npm run bench:isolates -- --stress --modes node,agent
npm run bench:isolates -- --full --calls 1 --out "$run/full.json" --csv "$run/full.csv"
```

For the full matrix use Chrome, the Playwright Firefox and WebKit builds, Bun, Deno,
a user systemd session with cgroup v2 and the matching isolated-vm build.
Inspect all rows even if a small isolate refuses a job.
