# Will this image job fit? The plan for 0.33

## Goal

- Resize a large upload on a small server with the usual call.
- Let a caller set a limit on the buffers PureJsImage allocates.
- Show when writing to a sink saves enough space to keep the same image.
- Explain when the job cannot start and what the caller can do next.
- Let a reader repeat the measurement in a sandbox, browser or server.

This work is unreleased. It follows [Answers that can be checked](evidence.md#for-the-next-cycle).
The checkout supports a managed limit for [JPEG and PNG resizes](../image-memory.md).
See [the results](#results), [open P0 items](#open-p0-items-in-order) and [roadmap](../../ROADMAP.md).

## Decisions

### 1. The caller sets the limit

The recipe describes the picture. The third argument describes the host. Omit `maxManagedBytes`
to keep today's behavior. The existing `limits.maxWorkingBytes` still applies where it does today.

```ts
import { convert, explainConvert, type ConvertRecipe } from 'purejsimage'

const recipe: ConvertRecipe = { format: 'jpeg', width: 800, quality: 80 }
const maxManagedBytes = 8 * 1024 * 1024
const plan = await explainConvert(file, recipe, { maxManagedBytes, destination: 'sink' })
if (plan.managedMemory?.status === 'fits') {
  await convert(file, recipe, { maxManagedBytes, sink })
}
```

The plan reads headers only. It does not decode pixels. The default destination is `collect`.
Use a repeatable input to plan first. For a one-shot source, call `convert` directly.
It opens the source once and checks the request again.

`plan.managedMemory` gives the status, destination, limit, buffers and reason. Each
[`ManagedMemoryBuffer`](../../src/working-memory.ts) has a kind, byte count and outputs.
Import the type from `purejsimage/convert`. It includes header, profile and quality trial
buffers. Variant plans keep their existing buffer kinds.

| Status | What the caller knows | What conversion does |
| --- | --- | --- |
| `fits` | The upper bound `requiredBytes` is within the limit. | Start the requested operation. |
| `over` | The bound exceeds the limit. | Refuse with `LIMIT_EXCEEDED` before writing. |
| `unknown` | There is no bound. Only a partial `countedBytes` may be available. | Refuse with `UNSUPPORTED_OPERATION` before writing. |

A profile after the first progressive JPEG scan can stop a job that fits the header plan.
The call returns `UNSUPPORTED_OPERATION` before writing. The bound covers library buffers for
one call. Allow extra space for caller input, retained output, code, JS objects, runtime
services and other jobs. Measure process RSS separately.

### 2. An error can describe a safe retry

Keep `ImageError`, its code, message and cause. These are example values for the photo in B02.
The numbers need a fresh check on each build.

```json
{
  "code": "LIMIT_EXCEEDED",
  "message": "The resize needs 8780929 bytes, above maxManagedBytes (8388608).",
  "details": {
    "stage": "plan", "limit": "maxManagedBytes", "unit": "bytes",
    "allowed": 8388608, "required": 8780929, "bytesWritten": 0,
    "alternatives": [{ "change": "sink", "sameOutput": true, "requiredBytes": 5168737 }]
  }
}
```

Errors name the limit the caller set. If a 200-byte canvas limit allows 50 pixels,
the 51st pixel needs 204 bytes. The error names `maxWorkingBytes` and gives both byte
counts. A tighter explicit pixel limit still reports `maxPixels`. See
[the limit checks](../../tests/bombs.test.ts).

[`Inspection.details`](../../src/inspect/types.ts) is optional. It carries the same
`ImageErrorDetails` as the corresponding error. A missing API goes in `missing`.
An unknown bound omits `required`. Retry once only if no bytes were written and the
offered sink preserves the output. Otherwise stop. Count successful writes if your sink
fails. Ask before changing the picture.

### 3. Keep the same inputs across hosts

Use the same browser module for each comparison. Time its import separately.
Check these [inputs](../../benchmark/isolates/inputs.mts) before a run. The sizes and SHA-256
prefixes below matched on Node 26.15.1. Save full hashes with the results.

| Job | Input | Bytes | SHA-256 prefix | Check on every call |
| --- | --- | ---: | --- | --- |
| `thumbnail` | [Old Faithful](../../benchmark/agent-tasks/inputs/geyser.jpg), 6000 × 4000 | 1,534,636 | `a0350082` | 800 × 533 JPEG and pinned digest. Use the [default JPEG setting](../../examples/cloudflare-dynamic-worker/jobs/thumbnail.ts) here. |
| `page` | Generated two-row report | 768 | `68bb0466` | Page 1, 800 × 400 RGBA and page notes. |
| `cite` | Same report | 768 | `68bb0466` | 23.4 dBm at 5.8 GHz, page, position, warnings and 279 × 45 crop. |
| `plane` | 24-plane Deflate TIFF | 348,510 | `bda94132` | Second 2048 × 2048 plane, sample values and red sum 270,532,608. |

Each row in [the result file](../../docs-astro/src/data/runtime-results.json) records one trial and pass.
For example, a failed timing row can include these fields.

```json
{
  "job": "cite", "mode": "isolated-vm", "trial": 1, "pass": "time",
  "location": "local", "status": "failed", "expected": false,
  "reason": "Array buffer allocation failed (isolated-vm limit 16 MB)",
  "timing": null, "memory": null, "unavailable": {}
}
```

Use `schema: "purejsimage.runtime-matrix/1"`. The adapter takes `MODE JOB CALLS PASS`.
Check every answer against Node.js. Bare hosts must give the same answers and decoded
pictures. PNG bytes can differ because the compressors differ. Use `null` with a reason
for missing readings. Keep process RSS, managed buffers, host and guest samples separate.
The adapter returns JSON with one check per call and versions, or an error with a code and
message. Times use milliseconds. Byte counts are integers.

## Starting measurements

### A photo with a 1 MiB inspection limit

With the installed 0.32.0 package, pass Old Faithful as bytes to `explainConvert` and `convert`.
Use the recipe in decision 1 and collect the output. Repeat with
`{ limits: { maxWorkingBytes: 1048576 } }` as the third argument.
Both plans gave `decoderBytes: null`, `outputPixelBytes: 1279200` and `wholePicture: false`.
Both conversions wrote the same 800 × 533 JPEG of 83,318 bytes (SHA-256 prefix `903e780b`).

The [inspection limit](../../src/inspect/limits.ts) permits streaming rows. The released
conversion did not enforce the [JPEG planner](../../src/working-memory.ts) bound.
At 0.32.0, `explainImage` and `encodeWithBudget` gave 14,962,420 bytes for collection
and 4,509,428 for a sink. The new limit also counts probes, metadata and reads.

### What we can reuse

- [Ordinary image tests](../../benchmark/ordinary/README.md) check a screenshot at its original size.
- [Agent tasks](../../benchmark/agent-tasks/README.md) grade files. Check retry decisions separately.
- The [isolate benchmark](../../benchmark/isolates/README.md) compares two citation designs.
- [Sandbox checks](../../sandboxes/check.sh) need the local pack in place of the release pin.
- The [Lambda handler](../../benchmark/aws-lambda/handler.ts) reads S3. Test the pack locally.

### Checks before the change

On `f3673534d` with Node 26.15.1, the 17 steps before `npm test` in `npm run check` passed when split up.
The project contract passed 49 tests and six focused suites passed 62.
The docs check warned about the [0.30.0 Deno pin](../../examples/deno-supabase/deno.json).
The [Dynamic Worker example](../../examples/cloudflare-dynamic-worker/package.json) pins 0.32.0.

`npm run package:types` checked 4,074 packed files and ran 73 guide examples. `npm run size:check`
matched the [recorded sizes](../../benchmark/generated/package-metrics.json). The core entry used
71,153 of 72,000 minified bytes. The combined scientific readers used 2,371,869 of 2,372,000.
Check shared imports first if either grows.

### What a small pull request runs

In `ci.yml`, every PR selects checks and runs the clean Node 26 job. Counts below exclude skipped jobs.
Elapsed time includes waiting. Runner time adds job durations, including jobs that overlap.
The first two examples predate the current selector. The last two rows are full runs.

| PR and change | Node test jobs | Browser jobs | Total jobs | Last to finish | Elapsed | Runner time |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [132, one JSON file](https://github.com/PureJsImage/PureJsImage/actions/runs/51635556364) | 0 | 4 | 6 | WebKit | 399 s | 593 s |
| [130, view fix and related files](https://github.com/PureJsImage/PureJsImage/actions/runs/51630860591) | 3 | 12 | 19 | CodeQL | 643 s | 4,179 s |
| [139, example and sandbox updates](https://github.com/PureJsImage/PureJsImage/actions/runs/52233856735) | 3 | 5 | 13 | CodeQL | 436 s | 1,750 s |
| [137, all of 0.32.0](https://github.com/PureJsImage/PureJsImage/actions/runs/52223861078) | 9 | 17 | 47 | CodeQL | 683 s | 8,950 s |
| [140, this milestone](https://github.com/PureJsImage/PureJsImage/actions/runs/52398982328) | 9 | 17 | 47 | CodeQL | 686 s | 8,933 s |

The two full runs selected jobs with the same names. The row for 140 leaves out the time of one
WebP job that waited for its checkout. The same job took 85 s for 137. Node test jobs took
2,065 s in total against 2,229 s, and browser jobs 4,328 s against 4,116 s.

Changes to `sandboxes/` also run [Sandbox installs](https://github.com/PureJsImage/PureJsImage/actions/runs/52233856729).
For PR 139 the seven jobs ran in parallel with CI and took 54 s elapsed and 226 runner seconds.

With the [main check records](https://github.com/PureJsImage/PureJsImage/actions/runs/52234038272)
for this commit, a change to `tests/working-memory.test.ts` selects one Node test job on each
of 22, 24 and 26, four browser jobs and CodeQL in addition to the two regular jobs.
A change to `src/errors.ts` selects 1,307 of 1,421 Node files and browser cases.
It also selects all seven Imazen formats, all three WASM formats, JPEG XL smoke, integrations,
benchmark types and the measurement demos. The selector still skips 114 cases.
These are selections only. This milestone changed no selection rule, so the same small change
selects the same jobs.

[Selection](../../scripts/ci-select.ts) runs all tests for changes to root `.nvmrc`, `.npmrc`,
`tsconfig*.json`, `scripts/ci-*`, `.github/workflows/ci.yml`, dependencies or other root package
settings such as exports. Local package version bumps alone stay scoped. The only npm scripts
that force a full run are `build`, `measurement:build-id:check`, `test:all` and `browser:test`.
A new benchmark command alone stays scoped. [CI](../ci.md) also selects everything without
a usable record. CodeQL checks the PR diff independently.

## Results

We took the median of the paired changes for each job and host. Of 182 time changes against
0.32.0, 101 are more than 5% faster, 77 are within 5% and four are more than 5% slower. In 82
of the 101, all trials of the new build beat all trials of 0.32.0. Of 71 changes of peak RSS, 65
are within 5%, two are lower and four are higher. Photos shrink faster on every host. Callers can set a buffer limit. More
jobs work without web APIs. Repeated questions run faster, and the PDF module is smaller.

### Paired results

On 28 December 2026 we compared 0.32.0 → `582dd9bdb` on an idle Intel i7-10700 with
Linux 7.0. Times and peak RSS are medians. Warm uses the median of five calls after the first.
Where pairs went both ways, brackets show the smallest and largest change within a pair, in the
same units. RSS includes startup. Deno and the browsers did not report process RSS.

| Job | Runtime | First ms | Warm ms | Peak RSS MiB | Pairs | Result |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| JPEG | Node | 348 → 184 | 308 → 147 | 110 → 108 | 5 | New pixels |
| JPEG | Node imports | 271 → 187 | 216 → 138 | 115 → 113 [-7.6, +2.8] | 5 | New pixels |
| JPEG, `convert` | Node | 359 → 196 | 311 → 147 | 173 → 170 [-5.5, +2.1] | 5 | New pixels |
| JPEG | Deno | 294 → 167 | 258 → 134 | n/a | 5 | New pixels |
| JPEG | Bun | 272 → 169 | 215 → 122 | 81.5 → 80.3 [-8.5, +0.3] | 5 | New pixels |
| JPEG | workerd | 317 → 200 | 282 → 159 | 122 → 120 | 5 | New pixels |
| JPEG | Chrome | 304 → 186 | 269 → 150 | n/a | 5 | New pixels |
| JPEG | Firefox | 397 → 266 | 348 → 240 | n/a | 5 | New pixels |
| JPEG | WebKit | 278 → 176 | 223 → 123 | n/a | 5 | New pixels |
| Progressive JPEG | Node | 201 → 165 | 154 → 116 | 123 → 118 | 5 | New pixels |
| Turned JPEG | Node | 142 → 113 | 92.2 → 70.6 | 112 → 112 [-3.9, +4.1] | 5 | New pixels |
| JPEG for a model | Node | 347 → 181 | 307 → 145 | 114 → 108 | 5 | New pixels |
| PNG, alpha | Node | 72.7 → 70.5 [-4.2, +2.9] | 32 → 32 [-1.6, +0.5] | 125 → 125 [-1.5, +0.6] | 5 | 1,914 bytes |
| WebP | Node | 217 → 220 [-13.6, +4.2] | 174 → 174 [-3.5, +0.3] | 104 → 103 [-1.8, +1.5] | 5 | 14,488 bytes |
| 4K comparison | Node | 554 → 522 [-43.1, +15] | 493 → 479 [-20.4, +4.3] | 181 → 197 [-1.2, +29] | 5 | RSS up in 4 |
| Scanned page | Node | 275 → 233 | 205 → 163 | 153 → 163 [-3.3, +17.8] | 5 | Pixels match |
| PDF page | Node | 86.1 → 83 [-5.2, +6.6] | 17.8 → 16 | 129 → 127 | 5 | Pixels match |
| PDF page | WebKit | 84 → 89 | 23 → 22 | n/a | 5 | First call slower |
| PDF page | 256 MiB cgroup | 88.2 → 87.2 [-6.1, +2.3] | 21.1 → 19.7 [-5.5, +1.5] | 120 → 121 [-9.9, +13.9] | 5 | Pixels match |
| Citation | Node | 148 → 137 [-29.5, +1] | 28.6 → 24 | 180 → 181 | 5 | Crop matches |
| Citation | Bun | 153 → 155 [-27, +9.4] | 61.6 → 59.4 | 132 → 130 [-6, +77.7] | 5 | Crop matches |
| TIFF plane | Node | 79.2 → 77.7 [-7.1, +0.9] | 51.6 → 51.5 [-7.5, +11.3] | 166 → 164 [-34.6, +17.6] | 5 | Sum matches |
| TIFF plane | Node imports | 94 → 94.9 [-5.7, +3.1] | 52.8 → 43.2 [-10.2, +15.9] | 165 → 171 [-10.5, +7.3] | 5 | Sum matches |
| TIFF plane | workerd | 70.8 → 69.8 [-8.6, +0.1] | 42.6 → 43.2 [-0.2, +1.3] | 143 → 154 [-0.7, +16] | 5 | Sum matches |
| Repeated rows | Node | 5747 → 1062 | 5237 → 724 | 265 → 239 | 5 | 120 answers |
| Varied nearby text | Node | 5751 → 1299 | 5407 → 885 | 270 → 235 | 5 | 120 answers |
| Single cells | Node | 1025 → 664 | 751 → 412 | 223 → 222 [-12.3, +0.2] | 5 | 12 answers |

The [runner](../../benchmark/isolates/README.md#compare-builds) alternated builds with
six calls per process. Since `7ac55d773`, trials clear inherited runtime settings, disable
the Node compile cache and give Deno a fresh cache. Import time is separate.
Direct workerd calls include transport. Node 26.15.1 ran browser bundles except in
`node-public` (Node imports). Other hosts used Deno 2.9.9, Bun 1.4.0, workerd
1.20261208.1, Chrome 159, Firefox 157 and WebKit 27.2. JPEG means Old Faithful at 800 px.

"New pixels" marks jobs that shrink 4:2:0 color in the new way. Both outputs passed their own
[check against sharp](../../benchmark/isolates/references.mts). The other answers and pixels
matched. Both builds passed in 624 of 705 pairs (1,410 rows). Percentages use the median of
paired changes for each job and host, excluding empty controls. The
[last three rows](#reading-tables) used source builds.

On Node.js 24.22.1 with Node imports, five pairs of eight calls gave settled CPU times.
The thumbnail went from 221 to 140 ms per warm call, three sizes of the photo from 756 to 492,
two screenshots compared from 140 to 49 and three questions about a table from 542 to 183.
A PNG resize, a TIFF plane and a search for a crop stayed within 5%.

To repeat, build the checkout and set `BASELINE` to the 0.32.0 npm archive.
Follow the [setup instructions](../../benchmark/isolates/README.md#quick-answer).

```sh
npm run bench:isolates -- --baseline "$BASELINE" --checkout . --trials 5 --calls 6 --full
```

Replace `--full` with `--jobs thumbnail,progressive,png-alpha,webp --modes node` for
the image comparison. Add `--convenience` to `--jobs thumbnail --modes node` for
`convert`. The full run kept failures and exited 1.

### The same photo at two limits

At quality 80 the JPEG needs a reservation of 8,780,929 bytes to collect the result
or 5,168,737 to drain it. At 8 MiB collection failed with zero writes. The sink gave
the same 84,236 bytes as collection at 16 MiB. The [limit](../image-memory.md#which-limit-applies)
covers library buffers for one call.

### Exact limits and live buffers

At `285b28453`, 101 JPEGs and 130 PNGs at [the exact bound](../image-memory.md#which-resizes-have-a-bound)
matched ordinary output by SHA-256, collected or drained. One byte below,
all 231 gave `LIMIT_EXCEEDED` without a write. After the change to photo color, a reviewer
repeated this at `a77449c10` with 300 random conversions and found no exception.

The reservation is generous. All five trials at `582dd9bdb` gave the same byte counts.

| Request | Reserved | Largest live sample |
| --- | ---: | ---: |
| Old Faithful, collect | 8,780,929 | 1,708,338 |
| Old Faithful, drain | 5,168,737 | 1,630,348 |
| 3072 × 2048 transparent PNG to 384 × 256, collect | 4,917,530 | 1,116,101 |
| Same PNG, drain | 3,995,354 | 1,116,093 |

Run `npm run bench:isolates -- --managed --jobs thumbnail,thumbnail-sink,png-alpha,png-alpha-sink`.
Samples after forced collection at reads, writes and return exclude caller input. They count
each backing store once and can miss short peaks. Measure RSS separately.

For a progressive JPEG with a late ICC profile, the plan gave `fits`. The conversion then
refused before writing, both collected and drained. The [guide](../image-memory.md#when-to-stop)
explains why execution can stop after a header check.

### Errors and retries

A valid request worked after each of 136 packed error cases. A forced ENVI reader on a JPEG
now suggests inspecting without it. Real ENVI headers still get companion advice.

Across 42 partial write and cancellation checks, no incomplete result succeeded. With a
1024-byte file limit, JPEG and PNG acknowledged 607 and 41 bytes respectively before failure.
Both temporary files reached 1024 bytes and were removed. On a failed second write, the sink
had accepted 20 JPEG bytes or 8 PNG bytes. The caller's own exception carries no byte count.
Track fulfilled writes separately and discard incomplete output.

### What ran in each host

The [matrix](../../benchmark/isolates/README.md) covered five jobs including the empty
control, 20 host settings and five trials. Of 500 timing rows per build, 420 passed in
0.32.0 and 487 at `582dd9bdb`. Most failures were on hosts without web APIs.

- The [Node VM](../../benchmark/isolates/hosts/context.ts) and isolated-vm 7.0.3 at
  32, 64 and 128 MB gained PDF rendering, citation and TIFF. Streaming compression and
  decompression now work without added globals.
- At 16 MB the thumbnail and page passed. Citation and TIFF failed to allocate an array
  buffer in all five trials each. Set `PJI_ISOLATED_VM` to the installed package directory
  to include these settings.
- In a 128 MiB cgroup, six TIFF calls ended in a kill in four of five trials with 0.32.0 and in
  three of five now. The citation was killed once with 0.32.0. All other jobs and sizes passed.
- Deno, Bun, workerd and browsers passed all timing trials. One memory trial of the empty
  control with 0.32.0 timed out in workerd. The empty Node control started at 80.8 MiB RSS and
  peaked at 80.9 MiB on the candidate.

For the same citation and crop, five memory trials gave median guest and host peaks
of 29.6 and 13.3 MiB with embedded code. A binding used 0.8 and 23.1 MiB.
Median workerd peak RSS in timing trials was 191.9 and 167.9 MiB respectively.
See [transport costs](../../benchmark/isolates/README.md#check-the-binding-with-two-callers).

### How long the checks took

At `9a978f8c2` the prepared citation pair took 4.84 to 6.88 s in three local runs with
other work on the machine. Smoke took 1.06 s, the two Node modes 6.31 s and stress 8.42 s.
These times measure the commands in D02.

### Long-lived and limited hosts

In the [stress run](../../benchmark/isolates/stress.mts), the same local Dynamic Worker handled
50 warm calls and 100 sequential images. The guest call count reached 160. No requests remained
active between stages. Both instance IDs stayed the same. Up to four reads overlapped.
JPEG processing stayed serial. Cancelling one request spared its neighbor. The fifth concurrent
upload received HTTP 429. Process RSS reached 175.5 MiB. Check retention over a longer run.

The [local Lambda handler](../../benchmark/aws-lambda/README.md) resized Old Faithful
and a 4000 × 3000 RGBA gradient and rendered a PDF. Node 26.15.1 ran three fresh processes
per setting, two calls each, with one CPU and no swap. All 108 calls passed across 128, 256, 512,
1024, 1769 and 2048 MiB cgroups. At 128 MiB, the largest process RSS across the three jobs
was 107.2 MiB. The largest cgroup peak was 60.0 MiB. Shared mappings can count toward RSS
while another group pays for them. These are local measurements.

The [offline sandbox job](../../sandboxes/README.md) gave the same thumbnail on Node 22.21.1,
24.22.1 and 26.15.1. An offline job does not establish that a hosted image builds or starts.

### More images and documents

All 19 [optional jobs](../../benchmark/isolates/README.md#optional-jobs) passed in browser
ESM on Node 26.15.1. WebP, animation, 4K comparison and model input ran only on Node.
The 150-page filing took two public page operations and read 1,852,116 bytes to find
and draw the BNSF row on page 55. The ambiguous fan reading returned both
labels and a crop. Preparing a 768 × 512 JPEG used 67,186 of the requested 100,000 bytes.

The TIFF test read a 64 × 64 region of a 4096 × 4096 Gray16 image. Four reads starting at
0, 0, 309,906 and 351,488 took 4, 4,096, 5,198 and 5,196 bytes. That makes 14,494 of
664,517 bytes, including four repeated bytes. The 4,096 values summed to 137,226,496.
The maximum was 35,092. The preview matched in all channels.

### First use of the package

Four trials started in empty folders with the pack from `91baba655`, one input and a task
naming no API. Each used local commands and installed guides. We scored the files and
commands afterwards. No one changed the request. Cost was unknown.

| First attempt | Result | Elapsed | Commands |
| --- | --- | ---: | ---: |
| Old Faithful, 800 px, quality 80, 8 MiB | Planned first and drained 83,318 bytes. SHA-256 started with `903e780b`. | 74 s | 11 |
| Same request, 3,000,000 bytes | Stopped without a file. Reported 5,786,737 bytes required. | 83 s | 13 |
| Interlaced PNG, 480 px, 8 MiB | Got `unknown`, wrote nothing and requested a non-interlaced PNG. | 65 s | 11 |
| Raman map, no plane selected | Showed all four planes and all 24 correct values. Explained the choice. | 155 s | 17 |

### Browser checks

The [live example](../../docs-astro/src/scripts/image-memory-worker.ts) checks JPEG and PNG.
The [results page](../../docs-astro/src/data/runtime-results.json) covers `582dd9bdb` alone.
Three trials with six calls each gave 138 successful timing rows,
six allocation failures at 16 MB and 36 separate memory rows.

### Package checks

At `582dd9bdb`, the pack had 4,104 unique paths and 109 export keys. It had no benchmarks,
test images, native add-ons or runtime dependencies. The conversion and citation guides
used 10,240 and 10,234 of 10,240 bytes each. The [one-file app](../../tests/tools.test.ts)
used 349,969 of 350,000 gzip bytes. The first `blocks` table loaded 101,948 of 102,400
gzip bytes excluding codecs and readers.

### Browser memory and startup

[Six alternating Chrome 159 pairs](../../benchmark/png/resize-memory.md) resized the 2560 × 1664
wiki screenshot to width 800. Median sampled live backing storage for collection fell from
8.08 to 1.66 MB. Sampling followed forced collection at stream reads and excluded the input.
The encoded bytes matched. The change limits writes to the browser inflater for large compact
images. Process RSS showed no reliable drop. CPU results varied with load.

An independent replay compared `ea790859e` with 0.32.0 on 120 generated PNGs. It varied
color type, depth, transparency and interlacing. Full and cropped conversions gave matching
encoded results for 104 files. Both builds returned the same errors on the other 16.

On Node, `convert` loaded faster in 28 of 30 pairs across six conversions. Median load time for
the thumbnail fell from 136.4 to 130.3 ms. The narrow JPEG job went from 11.4 to 11.9 ms.

The maintainer approved the new public import `purejsimage/cite/pdf` on 28 December 2026. At `582dd9bdb`
the same [citation job](../../examples/cloudflare-dynamic-worker/module.ts) used
1,763,843 minified bytes for PDFs and 5,558,831 for general citation.
The [browser declaration check](../../scripts/check-package-types.ts) passes a
`FileList` to both. The [PDF tests](../../tests/cite-pdf.test.ts) direct spectral
measurements to the general entry.

### Reading tables

These [counts](../../tests/read-tables.test.ts) exclude answers with warnings. The first
column of each comparison uses 0.32.0. The second uses `582dd9bdb`.

| Set | Wrong before | Wrong after | Right before | Right after |
| --- | ---: | ---: | ---: | ---: |
| 360 tables, 10,280 cells | 3 | 0 | 8,291 | 8,288 |
| 60 reports, 2,859 cells | 2 | 0 | 1,389 | 1,390 |
| Same reports, `each: "row"` | 1 | 0 | 576 | 574 |
| Same reports, named row column | 11 | 0 | 614 | 610 |

Warnings accompanied 4 and 380 wrong answers in the first two sets. All 177 negative
review cases now warn. Version 0.32.0 silently dropped 74 minus signs.

At `e443aae4c`, a reviewer asked for each of 32,088 numbers in 1,008 random tables. The tables have separate
and drawn signs, dashes for empty cells and all four page rotations. A silent error is a wrong
number, sign or unit without a warning.

| Call | Silent errors before | After | Sure and right before | After |
| --- | ---: | ---: | ---: | ---: |
| Row and column named | 1,453 | 0 | 23,285 | 22,757 |
| `find` | 574 | 0 | 8,656 | 8,473 |
| `readTables` | 440 | 0 | 9,113 | 8,920 |

A later review found that a minus far from its number was still missed in a ruled cell. The search now goes
to the borders of the cell. It ran on 1,282 numbers in 120 more random tables with eight styles of lines.

| Call | Silent errors before | After | Same with column lines before | After | Right before | After |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Row and column named | 139 | 54 | 76 | 2 | 862 | 837 |
| `find` | 146 | 54 | 83 | 2 | 716 | 691 |
| `readTables` | 53 | 33 | 20 | 0 | 919 | 892 |

The rest are in tables without lines between the columns, and two numbers behind dashed lines.

Another review of that change found a sign lost beside a label that touches the border, beside a colored box
and after a separate `%`. It also found that type under 9 pixels in the page drawing was not checked. All are
fixed, and the limit is 6 pixels now. In 100 random tables with 5.5 to 7.5 point type on a large page, silent
errors in tables with column lines went from 144 to 9 for a named row and column. No number without a sign lost its value there.

The last review of this search found that `readTables` was up to 4.5 times slower on tables with a typed
dash in each cell. After the fix, a table with 80 rows and 12 columns takes 1.5 seconds again, as in 0.32.0.

See [known limits](#known-limits) for the values that now come with a warning.

- A [separate sign](../../tests/collect-limits.test.ts) can leave text and a warning
  without a `value` or limit comparison. Cells like `(30)` or `<5` keep their text in `value`.
- Repeated questions return independent pictures and citations. Editing one PNG
  leaves the next intact.

For the [paired results](#paired-results), each batch asked 12 questions on page 55 of
[the 2024 Berkshire Hathaway report](../../benchmark/isolates/README.md#use-the-optional-filing).
Row lists cycled through 2024, 2023 and 2022 four times. The second set varied nearby text.
The third asked for single cells. Build order alternated. Warm time is the median of
three batches after the first. Answers and pictures matched. The answer hash omitted
`value` for text starting with `(`. Separate sign tests cover that case.

Warm batches of repeated rows took 85.5 to 86.5% less time. Varying nearby text also
beat the 50% goal in every pair. Median warm time for single cells fell from 751 to 412 ms.

## Progress

P0 marks required work. P1 is the next priority. P2 and hosted measurements are optional.
130 of 132 items have evidence for the full outcome.
Test names refer to [unit tests](../../tests/), [browser cases](../../browser-tests/),
[site tests](../../browser-tests/site/), [runner checks](../../benchmark/isolates/),
[Lambda](../../benchmark/aws-lambda/) or [sandboxes](../../sandboxes/).
A reference to part of an item only covers that part. A reference to its number covers all parts.

### A. Starting point

- [x] A01 (P0, no prerequisites). Identify the main commit after 0.32.0. Compare the candidate with that
      commit and account for every unrelated edit.
      Evidence from `0e665dff5` and the diff from `f3673534d` through `02a7f0202`.
- [x] A02 (P0, needs A01). Check the dependency list, first-party implementations and browser imports. Core
      stays portable JavaScript with no runtime dependencies. Native code, WASM, threads and network access
      stay opt-in.
      Evidence from `02a7f0202`, `package.json`, the unchanged lockfile and `npm run browser:check`.
- [x] A03a (P0, needs A01). Match npm integrity, source revision, version and exports to the 0.32.0 archive.
      Label a source build separately.
      Evidence from `9f2dcff26` and the 0.32.0 archive. SHA-256 starts with `c079d6ba2047`. All 108 export
      keys match.
- [x] A03b (P0, needs A03a). Resolve imports from separate clean installs of both packs. Prove which code the
      Cloudflare example runs with its checkout option.
      Evidence from `b70b3f879`, `9f9f26f70` and
      [the checkout check](../../examples/cloudflare-dynamic-worker/module.ts). All six bundles matched the
      candidate install.
- [x] A04 (P0, needs A01). Follow the roadmap link here. Check that every item has a priority, prerequisites,
      a test for completion and room for evidence.
      Evidence from `a24756c0a`, `0e665dff5` and the [roadmap](../../ROADMAP.md#current-plan).
- [x] A05a (P0, needs A01). Trace planning, limits, variants, errors, sources, sinks and command options
      through the current API, tests and guides. Record gaps.
      Evidence from `11bddba0f`, `27bb07f76`, [conversion limits](../image-memory.md#which-limit-applies) and the
      photo check above.
- [x] A05b (P0, needs A01). List reusable benchmarks, examples, site tools and package checks. Record the
      commands and failures on the unchanged tree.
      Evidence from `0e665dff5` and [starting measurements](#starting-measurements).

### B. A limit for one conversion

- [x] B01 (P0, needs A03a, A05a). Compare `convert`, `explainConvert`, `explainImage` and `encodeWithBudget`
      on Old Faithful with automatic orientation, width 800 and JPEG quality 80. Explain what a 1 MiB
      `limits.maxWorkingBytes` allows when decoder memory is unknown.
      Evidence from `0e665dff5`, [the inspection test](#a-photo-with-a-1-mib-inspection-limit) and
      [both plans](#the-same-photo-at-two-limits).
- [x] B02 (P0, needs B01). Check the example bounds above against both destinations. At 16 MiB compare all
      83,318 expected bytes. At 8 MiB check collection refusal and sink success. Explain any change.
      Evidence from `d2aa78aab`, `working-memory.test.ts` and
      [the photo replay](#the-same-photo-at-two-limits).
- [x] B03 (P0, needs A05a). Map each limit to its units, default and enforcement point. Cover input, pixels,
      decoded bytes, working buffers, output, page steps and concurrent work. Check existing PNG defaults.
      Evidence from `11bddba0f`, [the limit table](../image-memory.md#which-limit-applies), `bombs.test.ts` and
      `png.test.ts`.
- [x] B04 (P0, needs B03). Test the third argument in both APIs. Keep recipes, ordinary results, `variants`
      and `explainVariants` compatible.
      Evidence from `f5d305abf`, `c118e41ab`, `convert.test.ts`, `variants.test.ts` and
      `working-memory.test.ts`.
- [x] B05 (P0, needs B04). Verify all three plan statuses, reasons, destinations and buffer lists. Bound the
      metadata reads. Show partial counts only for unknown paths.
      Evidence from `c118e41ab`, `3dc11b73c` and `working-memory.test.ts` for all three statuses and the
      [header limit](../image-memory.md#when-to-stop).
- [x] B06a (P0, needs B05, C02a). Change the input or options after planning. Execution checks again, refuses
      over or unknown with zero writes and never reduces fidelity.
      Evidence from `c118e41ab`, `b22828d6a` and `working-memory.test.ts` for unknown paths and limits below
      the bound.
- [x] B06b (P0, needs B05). Prove a one-shot conversion opens once and a plan reads no pixels.
      Evidence from `c118e41ab`, `working-memory.test.ts` for progressive headers and the single source
      session in the photo replay.
- [x] B07a (P0, needs B06). Bound baseline JPEG resize to JPEG for collection and a draining sink. Include
      decode bands, EXIF rotation, resampling, queues, encoder and output.
      Evidence from `d2aa78aab`, `4292f942e` and `working-memory.test.ts` for rotation, color profiles and
      collection.
- [x] B07b (P0, needs B07a). Repeat with progressive JPEG. Include retained coefficients and check earlier
      outputs against the existing variant limits.
      Evidence from `a9adf153a`, `d9ccfb7db`, `working-memory.test.ts` and `variants.test.ts`. A profile between
      scans stops the conversion before the first write.
- [x] B07c (P0, needs B07a, B07b). Test both destinations at the exact bound and one byte below. Check tiny
      and invalid limits, abort and byte equality with ordinary conversion.
      Evidence from `d2aa78aab`, `a9adf153a`, `working-memory.test.ts` and
      [231 boundary checks](#exact-limits-and-live-buffers). The late profile test checks refusal even with
      partial decoding.
- [x] B08a (P0, needs B06). Count live copies, filters, rows, codec scratch, resize and output for a smaller
      PNG from non-interlaced 8-bit RGB and RGBA. Identify opaque runtime storage.
      Evidence from `a35a0848d`, `png.test.ts` and [the buffer counts](../../benchmark/png/resize-memory.md).
- [x] B08b (P0, needs B08a). Demonstrate a bounded photo resize and exact transparent pixels and metadata on
      small controls. Test the boundary and an interlaced or unsupported case. Leave open without a usable
      bounded path.
      Evidence from `2ad3cfe27`, `working-memory.test.ts`, `png.test.ts` and `image-memory.spec.ts`. See
      [the boundary checks](#exact-limits-and-live-buffers).
- [x] B09a (P0, needs B06). Check backpressure, completion and close on a real draining sink. Compare with
      collected output.
      Evidence from `c118e41ab`, `working-memory.test.ts` and `image-memory.spec.ts` for a separate reference
      resize.
- [x] B09b (P0, needs B09a, C02a). Fail a write and cancel midway. Check partial byte counts, abort and
      cleanup of temporary output. Never report success for an incomplete stream.
      Evidence from `2ad3cfe27`, `9f9f26f70`, `working-memory.test.ts` and `command.test.ts`. See
      [failed writes](#errors-and-retries).

### C. Errors and compatibility

- [x] C01 (P0, needs A03b). Record the same failures across packed JS, CLI, browser and fixed tasks. Flag
      wrong results, missing reasons and unhandled rejections.
      Evidence from `9f9f26f70`, `command.test.ts` and [136 packed cases](#errors-and-retries).
- [x] C02a (P0, needs A05a). Type the optional details on `ImageError`. Check existing codes, causes, step
      errors, caller errors and cancellation identities.
      Evidence from `405305018`, `fb0bc83c7`, `0f1a1f2a7`, `command.test.ts`, `inspect-commands.test.ts` and
      `error-handling.test.ts`.
- [x] C02b (P0, needs C02a, C01). Verify alternatives and missing APIs in text and JSON. Preserve exit codes
      and redaction.
      Evidence from `3a8434957`, `7282f8a43`, `f080c55ae`, `2b23a3b1e`, `bombs.test.ts`, `command.test.ts`,
      `convert.test.ts`, `open-view.test.ts`, `cite-pdf.test.ts` and `scientific-reader-registry.test.ts`.
- [x] C03a (P0, needs C02a). Check truncated and unsupported input, wrong hints, missing companions, ambiguous
      selections, empty answers and invalid dimensions. Run a good job next.
      Evidence from `bdcfffba1`, `convert.test.ts`, `bombs.test.ts` and `animation-limits.test.ts`. Dropping the
      forced reader produced an 84 × 69 PNG.
- [x] C03b (P0, needs B09, C02b). Interrupt range reads, abort before and during work, and fail a sink or
      limit. Check listener and handle counts, close or abort and fresh output on retry.
      Evidence from `9f9f26f70`, `stream-cancel.test.ts` and `source-contract.test.ts`. Retries passed without
      extra listeners or handles.
- [x] C03c (P0, needs C02b). Remove Web APIs at import and call time. Verify which operation needs each
      global.
      Evidence from `8420ace2a`, `node --experimental-vm-modules benchmark/isolates/bare.mts --omissions`.
- [x] C04a (P0, needs B06, C02b). Compare JS, CLI JSON, browser and command recovery details. Parse stdout
      separately from diagnostics on stderr.
      Evidence from `9f9f26f70`, `3a8434957`, `command.test.ts` and `convert.test.ts`. The portable command directs
      managed requests to the Node CLI.
- [x] C04b (P0, needs C04a, B07). Retry to a sink with identical output. Stop if it still fails. Require
      consent to change size, quality, color, page, range, frame, uncertainty or precision.
      Evidence from `09a88dc46`, `b22828d6a`, `27bb07f76`, `convert.test.ts` and `image-memory.spec.ts`.
- [x] C05a (P0, needs A03b). Compare public imports, declarations, supported module systems and tree shaking
      on supported Node versions and browser builds. Check for Node globals and new polyfills.
      Evidence from `0da74d2af`, `0b86b16d5`, `package-exports.test.ts`, `tools.test.ts` and
      [packed consumer checks](../../scripts/check-package-types.ts). The comparison covered 268 previous imports
      and six new PDF functions. Both citation imports accept `FileList` in browsers.
- [x] C05b (P0, needs C05a). Run the same conversions in both installs with offset views, blobs, range reads,
      streams, sinks and cancellation.
      Evidence from `9f9f26f70`, `source-contract.test.ts` and `stream-cancel.test.ts`. Both archives passed the
      same input and cancellation checks.
- [x] C06a (P0, needs A05a). Reproduce wrong columns for Power and Power limit in watts. Test a one-row table,
      changed headings, units, signed conditions and ambiguous pages.
      Evidence from `af04068b7`, `collect.test.ts`, `collect-names.test.ts`, `read-tables.test.ts` and
      `table-breaks.test.ts`.
- [x] C06b (P0, needs C06a). Check values, units, positions, notes and crops after fixes. Count both useful
      answers and silent errors on the same questions.
      Evidence from `ebd62dc33`, `collect-limits.test.ts`, `collect-over-pages.test.ts` and
      [the four repeated counts](#reading-tables).

### D. Repeat a measurement

- [x] D01a (P0, needs A05b). Select jobs, hosts, trials, calls, output and whether to sample in one command.
      Reuse [the isolate benchmark](../../benchmark/isolates/README.md).
      Evidence from `ccf0e1cb3`, `matrix.test.mts` and the `--jobs all` run above.
- [x] D01b (P0, needs D01a). Prepare inputs and modules once per build. Refuse stale hashes. Repeat a job
      without a new build.
      Evidence from `2f12b1ff1`, `prepare.mts`, `matrix.test.mts` and the repeated raw V8 run.
- [x] D02a (P0, needs D01). Run smoke, paired citation, local matrix and optional stress commands. Record
      elapsed time and keep the thorough comparison available.
      Evidence from `ccf0e1cb3`, `814abccaa`, `matrix.test.mts`, [the matrix](#what-ran-in-each-host) and
      [stress checks](#long-lived-and-limited-hosts).
- [x] D02b (P1, needs D02a). Run the prepared citation pair in under 10 s. Report the observed range outside
      CI.
      Evidence from `9a978f8c2`, `matrix.test.mts` and [three timed pairs](#how-long-the-checks-took).
- [x] D03 (P0, needs D01a). Validate rows against decision 3. Include revision or package, API, destination,
      input and bundle hashes and bytes, CPU, platform, runtime and engine versions, limits, location,
      warmups, sample count, method and check digest.
      Evidence from `fb9e46dde`, `result.test.ts`, `matrix.test.mts` and
      [sample rows](../../docs-astro/src/data/runtime-results.json).
- [x] D04a (P0, needs D03). Exercise `ok`, `wrong`, `refused`, `missing-capability`, `failed`, `timeout`,
      `killed`, `skipped` and `untested`. Record explicit expectations. Unexpected rows exit 1.
      Evidence from `d0ef73739` and `matrix.test.mts`. The two allocation failures gave exit 1.
- [x] D04b (P0, needs D04a). Keep completed rows after a failure, continue independent jobs and show
      incomplete rounds. Require separate evidence for an out-of-memory diagnosis.
      Evidence from `d0ef73739` and `matrix.test.mts`. An interrupted run retained one of ten rows. Reporting it
      returned exit 1. The full run kept all 115 rows.
- [x] D05 (P0, needs D04). Generate terminal, JSON, CSV and compact site data from the same results. Trace
      each summary to raw trials.
      Evidence from `8b3c33943`, `bb553f658`, `matrix.test.mts`, `--report` and `runtime-memory.spec.ts`.

#### Hosts

- [x] D06 (P0, needs A03b, D17). Verify all four jobs on supported and development Node versions. Report
      installed package and browser ESM separately.
      Evidence from `b70b3f879` and
      [the archive checks](../../benchmark/isolates/README.md#repeat-with-clean-installations). All 48 calls
      passed on Node 22.21.1, 24.22.1 and 26.15.1.
- [x] D07 (P0, needs D17). Run the same files offline in actual Deno and Bun. Record versions and check output
      through completion.
      Evidence from `2f12b1ff1`, `check.mts` and [the Deno and Bun rows](#what-ran-in-each-host).
- [x] D08 (P0, needs D17, C03c). Use [the Node context](../../benchmark/isolates/bare.mts) with minimal
      globals. Remove each in turn and verify the operation and error. Label this a compatibility test.
      Evidence from `08758ecf4`, `9853491a4`, `bare.mts --omissions` and `isolates.pw.ts`.
- [x] D09 (P0, needs D17). Verify identical answers in local workerd with direct code, embedded code and a
      fixed binding.
      Evidence from `ebd62dc33`, `check.mts` and [75 timing rows per build](#what-ran-in-each-host).
- [x] D10 (P0, needs D17). Run raw V8 with isolated-vm at 16, 32, 64 and 128 MB on JPEG. Check missing globals
      on the other jobs and retest with them.
      Evidence from `08758ecf4`, `84ea91c6a`, `compression-stream.test.ts` and
      [the raw V8 repeat](#what-ran-in-each-host). The fallbacks removed the need to inject globals.
- [x] D11 (P0, needs D17). Compare Chromium page and dedicated Web Worker output, transfers, abort and
      cleanup. Record version and available counters.
      Evidence from `6cde1aa5d`, `6723ab6a7`, `hosts.pw.ts`, `isolates.pw.ts` and
      [the matrix](#what-ran-in-each-host).
- [x] D12 (P1, needs D17). Verify output in Firefox and WebKit. Keep answers visible when
      memory counters are absent.
      Evidence from `9853491a4`, `hosts.pw.ts`, `isolates.pw.ts` and [the matrix](#what-ran-in-each-host).
- [x] D13 (P1, needs D17, D26). Run offline Linux trials under real cgroup limits from 128 through 256, 512,
      1024 and 2048 MiB. Record CPU, swap, process and whole group.
      Evidence from `ba031f9c5`, `local.test.ts` and [six cgroup limits](#long-lived-and-limited-hosts).
- [ ] D14 (P1, needs D33). Test available [sandbox templates](../../sandboxes/) with a local pack. Distinguish
      building a template, running a hosted job and solving a task.
      `a10139d11` and `run.test.ts` cover a staged job. The template images are [deferred](#deferred-work).
- [x] D15 (P1, needs D31, D32). Run handlers locally and verify the deployment instructions against their
      inputs and outputs. List live runs separately.
      Someone new to the project followed the Lambda, Express, Next.js, Workers, PDF Worker, Dynamic Worker
      and Supabase guides with the local pack. Each got a JPEG, a PNG, text, an empty body and a body over
      the limit. `416dd6b06` corrects what did not match. [Live runs](#optional-hosted-work) are separate.
- [x] D16 (P2, needs D17). Test one unresolved compatibility question on another available JS host. Record the
      version and answer without adding required tools.
      GNOME JavaScript 1.88.0 ran all five browser bundles of `661d46ff8` with the right answers. See
      [the runner notes](../../benchmark/isolates/README.md). The runner does not require this host.

#### Inputs and answers

- [x] D17a (P0, needs D01b, D03). Verify every cold, warm and sampled call and both sides of the binding
      against the four controls. Time the operation separately from verification.
      Evidence from `2f12b1ff1`, `check.mts` and `matrix.test.mts` for warm calls and both sides of the
      binding.
- [x] D17b (P0, needs D17a). Compare deterministic bytes or independent RGBA, text and numeric answers.
      Investigate changed digests including different PNG encodings.
      Evidence from `2f12b1ff1`, `matrix.test.mts` and
      [the answer checks](../../benchmark/isolates/README.md#check-the-answers).
- [x] D18 (P0, needs D06, D07, D08, D09). Repeat the eight configurations including D10 where available with a
      load control. List failures and unavailable hosts beside successes. Use fresh timings for any
      comparison.
      Evidence from `d0ef73739`, `ccf0e1cb3`, `matrix.test.mts` and
      [all 100 job and host combinations](#what-ran-in-each-host).
- [x] D19a (P0, needs D09, D28). Compare citation in both designs. Measure host and guest in each and process
      RSS separately. Check the same answer and crop.
      Evidence from `8b3c33943`, `runtime-memory.spec.ts` and
      [the two citation designs](#what-ran-in-each-host).
- [x] D19b (P0, needs D09). Show which operations cross the binding. Verify requests cannot inherit another
      user's bytes, results or identity.
      Evidence from `5acb125bf` and `workerd.mts --users`. Concurrent PDF and JPEG requests preserved separate
      names, byte counts and hashes. Reuse failed. Only `size()` and `run()` crossed the binding. The example
      does not authenticate users.
- [x] D20a (P0, needs D25, D17). Inspect a large file without pixels. Resize the reference JPEG, a progressive
      photo and an EXIF rotation. Check convenience and narrow imports.
      Evidence from `162f54c3d` and
      [the import comparison](../../benchmark/isolates/README.md#compare-imports-and-sample-managed-buffers).
      Both paths passed on the same photos.
- [x] D20b (P0, needs D20a, B08). Compare collection and draining on photos and a large transparent PNG.
      Include an interlaced control and verify alpha.
      Evidence from `162f54c3d`, `matrix.test.mts` and [the draining checks](#exact-limits-and-live-buffers). The
      interlaced control matched the expected pixels.
- [x] D21a (P0, needs D25, D17). Render a scan with large images, a dense report or map and a multipage
      filing. Record page operations and bytes read.
      Evidence from `57730a1d3`, `d047c944c` and [the page checks](#more-images-and-documents).
- [x] D21b (P0, needs D21a). Check extracted figures and repeated questions on one page, including an
      ambiguous answer and its crop.
      Evidence from `d047c944c` and `collect-over-pages.test.ts`. The 23.4 W question returned both fan labels and
      a 737 × 118 crop.
- [x] D22 (P0, needs D25, D17). Verify a compressed plane and a high-depth region of a large tiled file. Match
      values, preview and byte ranges. Flag full reads.
      Evidence from `d047c944c`, `matrix.test.mts` and `xray-memory.spec.ts`. See
      [the exact reads](#more-images-and-documents).
- [x] D23a (P1, needs D25, D17). Check a WebP thumbnail and one selected animation frame with optional
      acceleration measured separately.
      Both default jobs passed at `460fb0282`. With `d7ccef907` the separate job `webp-wasm` took 113 ms warm
      and 171 ms for the first call. The JavaScript job took 210 and 288 ms.
- [x] D23b (P1, needs D25, D17). Compare two 4K screenshots and prepare an image for vision input. Verify
      dimensions, format and byte ceiling.
      Evidence from `460fb0282` and [the optional jobs](../../benchmark/isolates/README.md#optional-jobs). The 4K
      pair showed an edit. The JPEG used 66,521 bytes.
- [x] D24a (P0, needs D17). Run at least 50 warm calls mixing sizes, failure, cancellation and recovery. Track
      retained memory and resources. Complete 100 sequential images on one path.
      Evidence from `ccf0e1cb3`, `814abccaa` and [the recovery checks](#long-lived-and-limited-hosts).
- [x] D24b (P0, needs D24a). Try one, two and where useful four independent jobs. Prove overlap or
      serialization and isolate identity. Test a host limit, separate outputs and independent aborts.
      Evidence from `814abccaa`, `6dc44dbfd`, `matrix.test.mts` and
      [the overlap check](#long-lived-and-limited-hosts).
- [x] D25 (P0, needs A05b). Check licenses, attribution, source, modifications, dimensions, hashes and sizes
      before using new inputs. Pin expected answers and destinations. Keep large data outside npm and initial
      loads.
      Evidence from `b70b3f879`, `matrix.test.mts`,
      [fixture credits](../../benchmark/isolates/README.md#check-the-inputs) and the archive check in G05a.
      Keep the annual report external. Permission to redistribute it is unclear.

#### How to measure

- [x] D26 (P0, needs D03). Report reservation, observed managed peak, heap plus backing storage, after-call
      memory, RSS, cgroup and provider data separately. Label configured limits.
      Evidence from `162f54c3d`, `7db102589`, `matrix.test.mts` and
      [sample limits](#exact-limits-and-live-buffers). Provider counters are untested.
- [x] D27a (P0, needs D26). Use fresh processes for high-water trials. Include idle and empty controls.
      Separate startup, input, first and warm compute, transfer and total time.
      Evidence from `d7ccef907` and `matrix.test.mts`. A separate pass times the copy in, the run and the copy
      out in workerd, browsers and bare V8. The ordinary total still includes an overlap in workerd.
- [x] D27b (P0, needs D27a). Report wall time, CPU where available, throughput, bytes read and written, size
      and fidelity. Test missing platform counters without losing job results.
      Evidence from `8fd5b5685` and `matrix.test.mts`. Deno kept the answer with no RSS reading.
- [x] D28 (P0, needs D27a). Sample workerd before, during and after a call in a separate pass. Document missed
      short or native allocations and copies from transport, cloning, encoding and storage.
      Evidence from `d0ef73739`, `matrix.test.mts` and separate memory passes. See
      [transport copies](../../benchmark/isolates/README.md#check-the-binding-with-two-callers).
- [x] D29a (P0, needs D27, D28). Alternate matched builds without competing load. Use at least five pairs
      where possible and more when the benchmark requires it. Show cold and warm medians, ranges, counts and
      failures.
      Evidence from `7ac55d773`, `ebd62dc33`, `matrix.test.mts`, [paired results](#paired-results) and
      [all failures](#what-ran-in-each-host).
- [x] D29b (P0, needs D29a). Repeat significant improvements on the integrated build and disclose variation.
      Keep pilots separate.
      Evidence from `ebd62dc33`, `matrix.test.mts` and [the repeats](#paired-results). The earlier
      Chrome storage sample is separate. The PNG repeat showed no large RSS gain.
- [x] D30 (P0, needs D02a, D05). Reproduce a single row, one job across hosts, local matrix, stress and site
      data from a clean install. List versions and optional tools. Test checkout and pack.
      Evidence from `b70b3f879`, `matrix.test.mts`, D06 and
      [the clean install procedure](../../benchmark/isolates/README.md#repeat-with-clean-installations).

#### Local checks for deployment and use

- [x] D31a (P0, needs A03b, D17). Test the packed Lambda handler locally on a JPEG thumbnail, PNG resize and
      PDF page. Time storage, compute and verification separately.
      Evidence from `ba031f9c5`, `local.test.ts` and [108 local calls](#long-lived-and-limited-hosts).
- [x] D31b (P0, needs D31a). Specify 128 MB for a narrow job, 256, 512 and 1024 MB, optional 1769 MB and one
      matched arm64 and x86_64 pair. Distinguish smallest successful tier and lowest measured cost.
      Evidence from `ba031f9c5`, `local.test.ts` and the
      [Lambda trial plan](../../benchmark/aws-lambda/README.md).
- [x] D32 (P0, needs D09, D24b). Provide a reproducible hosted check for direct and dynamic Workers and a
      binding. Include CPU and overlap. Verify provider limits before citing them.
      Evidence from `8ec5b2b37`, `814abccaa`,
      [the hosted checklist](../../benchmark/isolates/hosted/README.md) and the local overlap check.
- [x] D33 (P0, needs A03b, D17). Stage an offline example with the existing installer. Verify output without
      network access. Give E2B and Vercel recipes using the same job IDs and separate sandbox overhead.
      Evidence from `a10139d11`, `sandboxes/run.test.ts` and
      [the offline thumbnail](#long-lived-and-limited-hosts).
- [x] D34a (P0, needs A03b, C04b). Stage only a pack, input and task for a new consumer. Test an 800 px
      fixed-quality request at 8 MiB, an impossible limit and an unsupported or ambiguous case.
      Evidence from `91baba655`, [four fresh installs](#first-use-of-the-package) and the separate boundary
      controls in `working-memory.test.ts`.
- [x] D34b (P0, needs D34a). Score after submission. Report first attempts, retries, choice of sink or stop,
      fidelity, tools, access, time and observed cost separately from scripted checks.
      Evidence from `91baba655` and [the scored results](#first-use-of-the-package). `working-memory.test.ts`
      checks the retry rule separately.
- [x] D35 (P0, needs A05b). Give setup, validation, expected fields and cleanup for each optional service.
      Show local results independently of live access.
      Evidence from `ba031f9c5`, `8ec5b2b37`, `a10139d11` and the [service guides](#optional-hosted-work).

### E. Where the time and memory go

- [x] E01a (P0, needs D25). Pin inputs and outputs. Check
      [earlier experiments](../../benchmark/optimization-log.md). Profile CPU, startup, eager imports,
      allocations, live copies and repeated reads.
      Evidence from `2ad6117a0`, `jpeg.test.ts` and [the browser and reader profiles](#browser-memory-and-startup).
- [x] E01b (P0, needs E01a). Rank costs on real jobs. Profile again after each change. Drop experiments that
      lose or only help synthetic cases.
      Evidence from `2ad6117a0`, `jpeg.test.ts` and [rejected PNG changes](../../benchmark/png/resize-memory.md).
      Joining the WebP reads almost doubled the live sample.
- [x] E02a (P0, needs E01a, D20a). Inspect PNG resize and JPEG collection for full frames, duplicate buffers,
      retained rows and conversions. Verify exact output on small and large files.
      Evidence from `3fa83e18a`, `a35a0848d`, `3e3138a0f`, `png.test.ts`, `png-chunks.test.ts` and
      `working-memory.test.ts`.
- [x] E02b (P1, needs E02a, D29). Reduce measured peak memory or median CPU by at least 20% on one ordinary
      web job. Check the other metric and output too.
      Evidence from `9350a7bbc`, `582dd9bdb`, `jpeg.test.ts` and [the paired photo runs](#paired-results).
      Warm CPU time for the thumbnail fell by 36% with Node imports. Peak RSS went from 120 to 121 MiB.
      The new pixels are [closer to a reference](../../benchmark/optimization-log.md#photo-color-at-the-size-it-needs-december-28-2026)
      on average. The PNG resize stayed within 5%.
- [x] E03a (P0, needs E01a, D21b). Bound table reuse for `each: "row"` within one job. Check one and many
      questions, same page number in different files, changed options, abort, ambiguity and memory after
      disposal.
      Evidence from `28fb0ce0c`, `887a819a4` and `collect-over-pages.test.ts`. Repeated row answers keep
      independent pictures and citations. See [the batch checks](#reading-tables).
- [x] E03b (P1, needs E03a, D29). Halve the time for repeated questions on a real report page with the same
      answers.
      Evidence from `ebd62dc33`, `collect-over-pages.test.ts` and [five pairs](#reading-tables).
- [x] E04a (P0, needs E01a). Trace JPEG, PDF rendering, citation, commands and conversion imports. Explain the
      size difference between page and citation. Separate transfer, code, startup and operation memory.
      Evidence from `78bba5c80`, `tools.test.ts` and [the import profiles](#browser-memory-and-startup).
- [x] E04b (P0, needs E04a). Test narrower existing imports. Check fallback, single-file dynamic use and
      public exports before retaining a change.
      Evidence from `98497b16c`, `54d751ab9`, `cite-pdf.test.ts`, `tools.test.ts` and `cite.pw.ts`. The new import
      was approved on 28 December 2026.
- [x] E05 (P0, needs D24a). Check retained input views, listeners, readers, queues, background work, Web
      Workers and blob URLs. Fix reproduced leaks. Label forced GC diagnostics separately.
      Evidence from `651490035` and `cf71f630c`. `browser-runtime.test.ts` checks one listener after reload.
      `open-files.test.ts` checks closed pages and views with forced GC for diagnosis. `image-worker.pw.ts`
      checks queues, timeout, cancellation and shutdown. Only the test creates and revokes its blob URLs.
- [x] E06 (P0, needs C03c, D08). Try narrower imports or lazy setup for missing globals. Name any required
      service and fallback. Test that a resource error cannot start a costlier path.
      Evidence from `84ea91c6a`, `8c0513048`, `compression-stream.test.ts` and `open-view.test.ts`. A failed
      allocation or checksum never retried in a second implementation.
- [x] E07a (P0, needs D29, E01b). Compare integrated and published builds by fixture, operation, implementation,
      host, versions, method, units, trials, time, memory, quality and size. Include regressions.
      Evidence from `582dd9bdb`, `matrix.test.mts`, [the comparison](#paired-results) and
      [regressions](#missed-goals).
- [x] E07b (P0, needs E07a). Check orientation, ICC, alpha, depth, numbers, text and crop meaning. For missed
      targets give the attempted change, bottleneck and next experiment.
      Evidence from `ebd62dc33`, `working-memory.test.ts`, `png.test.ts`, `metadata-preservation.test.ts`,
      `collect-over-pages.test.ts`, [16-bit values](#more-images-and-documents) and [misses](#missed-goals).
- [x] E08 (P1, needs E06). Add first-party streaming inflate and deflate for hosts without compression streams.
      Check bounded storage, damaged input and cancellation. Run thumbnail, page, cite and plane in bare V8
      without added globals and match all four pinned answers.
      Evidence from `5ebe52de3`, `08758ecf4`, `84ea91c6a`, `compression-stream.test.ts`, `hosts.pw.ts` and
      `bare.mts --omissions`. All four answers matched in bare V8 at 32, 64 and 128 MB.

### F. Try the job in a browser

- [x] F01 (P0, needs B05). Keep the fast formula at `/tools/image-memory-calculator/`. Add a live operation on
      the local build. Label estimates, reservations and measured RSS separately.
      Evidence from `14a235873`, `image-memory-calculator.test.ts` and `image-memory.spec.ts`.
- [x] F02a (P0, needs F01, D25). Offer Old Faithful at 800 px, 8 and 16 MiB presets and a custom limit. Show
      both destinations, largest buffers and copyable code for the settings.
      Evidence from `14a235873` and `image-memory.spec.ts` for the presets, buffer table and code.
- [x] F02b (P0, needs F02a). Try a local file without uploading it. Compare a supported progressive photo or
      transparent PNG.
      Evidence from `14a235873` and `image-memory.spec.ts` for local files and progressive input.
- [x] F03a (P0, needs F02a, C04b). Show the actual refusal and sink retry at 8 MiB. If the bounds move, derive
      a limit between them. Show what to do when neither fits.
      Evidence from `14a235873`, `image-memory.spec.ts` for refusal and `working-memory.test.ts` for the stop
      rule.
- [x] F03b (P0, needs F03a, F04). Check output dimensions, byte count, preview and equality with a separately
      requested higher-limit reference.
      Evidence from `14a235873` and `image-memory.spec.ts` for the 16 MiB reference and SHA-256.
- [x] F04 (P0, needs B09, F01). Drain and count or hash chunks as they arrive. Disclose storage for preview,
      download, comparison and browser buffers. Keep reference work outside the limited run.
      Evidence from `14a235873` and `image-memory.spec.ts` for the drained output and separate preview.
- [x] F05a (P0, needs F02). Test lazy loading, local input validation, progress, cancel, retry, reset and
      disposal. Rapid requests must show only the latest result.
      Evidence from `14a235873` and `image-memory.spec.ts` for network requests, reset and cancellation after
      edits.
- [x] F05b (P0, needs F05a). Verify responsive keyboard controls, visible focus and accessible status messages.
      Check that sample and codec downloads wait for use.
      Evidence from `ec782c826`, `image-memory.spec.ts` and `xray-memory.spec.ts` at 390 and 1280 px.
- [x] F06 (P0, needs D05). Show the four jobs at `/benchmarks/memory/` in static HTML. Let readers select a
      task and copy the command behind a result.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` with and without scripting.
- [x] F07 (P0, needs F06, D26). Identify input, output, date, host, version, units, method and range. Show
      host beside guest, startup beside first and warm calls. Name missing, refused, failed and untested cells
      in text. Never rank missing data.
      Evidence from `8487a4706`, `result.test.ts` and `runtime-memory.spec.ts`
      on the [recorded data](../../docs-astro/src/data/runtime-results.json) in `6f208b953`.
- [x] F08 (P0, needs F07, D19). Switch one citation between embedded code and binding. Show the answer, crop,
      file location and both samples. Distinguish recorded workerd data from work in the browser.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` for switching citation designs.
- [x] F09a (P0, needs F06). Link deterministic JSON, CSV and method. Verify the build and page load run no
      benchmarks.
      Evidence from `90b5bb81e`, `runtime-memory-data.test.ts` and `runtime-memory.spec.ts` for page data
      and downloads.
- [x] F09b (P0, needs F09a). Assess local result comparison. If enabled, limit file size, validate rows,
      report invalid data, match settings, keep data local and restore defaults on reset.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` for matching, size limits, invalid input and
      reset.
- [x] F10 (P1, needs D22). Show fetched bytes versus total bytes for a tiled region in Raster X-Ray or an
      equivalent example. Check the ranges and values on a controlled source.
      Evidence from `e4d12d146` and `xray-memory.spec.ts` for the four
      [TIFF ranges](#more-images-and-documents), values and repeated bytes.
- [x] F11 (P0, needs F05, F07). Link from the homepage JPEG section, performance pages, tools, isolate guide
      and relevant docs. Reach each example in two clicks. Preserve existing workflows and initial load.
      Evidence from `73ac1c249`, `e4d12d146`, `xray-memory.spec.ts` and `image-memory-calculator.test.ts` for
      the links, lazy loads and formula.
- [x] F12a (P0, needs C04b, A03b). Run ordinary, limited and faithful retry examples from the pack. Share
      conversion code across thin Node, Lambda and Worker adapters.
      Evidence from `0f588d081`, `bf3573365` and `working-memory.test.ts`. The
      [shared example](../../examples/image-memory/thumbnail.ts) gave the same 83,318 bytes.
- [x] F12b (P0, needs F12a, E06, D30). Explain when to drain, stop, change the request with consent, reduce
      concurrency or move hosts. Give exact missing API fixes and local commands.
      Evidence from `0f0ef25f6`, `73d72e160`, `3510fe585`, `package-guides.test.ts` and
      [the memory guide](../image-memory.md#when-to-stop).
- [x] F13 (P0, needs F12). Check installed instructions, CLI help, documentation inputs, discovery files and
      roadmap for a short retry and stop rule. Keep older measurements labeled.
      Evidence from `fba242e04`, `3510fe585`, `package-guides.test.ts`, [CLI help](../../src/cli/help.ts) and the
      [roadmap](../../ROADMAP.md#current-plan).
- [x] F14 (P0, needs E07, F08). Check whether an article adds measured evidence. If so, show photo and citation
      code, remaining failures and unreleased status. Otherwise record why it was omitted.
      Evidence from `6f208b953` and the [8 MiB article](../../docs-astro/src/pages/blog/purejsimage-0-33.astro).
      The retry matched all 83,318 bytes. The PDF crop used 2,474 bytes.
- [x] F15a (P0, needs F11, F09). Test the built site at desktop and mobile widths with sample, local, unknown,
      invalid, refused and cancelled requests. Try retry, reset, comparison, commands, keyboard, links and
      history.
      Evidence from `ec782c826`, `08a79ef65`, `image-memory.spec.ts`, `runtime-memory.spec.ts` and
      `xray-memory.spec.ts`. See [browser checks](#browser-checks).
- [x] F15b (P0, needs F15a). Inspect console, requests and screenshots for errors, clipping, unreadable tables
      and overflow after fixes. Save public-fixture screenshots outside npm.
      Evidence from `08a79ef65` and `xray-memory.spec.ts`. Fourteen screenshots covered seven states at 390 and
      1280 px. No horizontal overflow or console errors appeared.

### G. CI and installation

- [x] G01 (P0, needs A01). Record the jobs and durations for recent scoped changes. Replay small edits and
      identify every full-run trigger without changing selection.
      Evidence from `0e665dff5`, `ci-scope.test.ts` and [the CI comparison](#what-a-small-pull-request-runs).
- [x] G02 (P0, needs A05b). Put small deterministic tests in the nearest suites. Cover exact limits, zero
      writes, missing APIs, alpha, abort and recovery. Reuse browser coverage and check duration.
      Evidence from `26ca076cd`, `90b5bb81e`, `working-memory.test.ts`, `compression-stream.test.ts`,
      `png.test.ts`, `cite.pw.ts` and `runtime-memory-data.test.ts`. The PDF tests took 46.76 s before
      and 2.98 s after the change across three browsers. A repeat took 4.97 s. The 161 cases matching
      unit test titles added since `f3673534d` took 13.23 s in total. The slowest took 1.92 s.
      These sums on a shared machine exceed the 3 s target. Measure CI time separately.
- [x] G03 (P0, needs G01, G02). Target less than 10 s added to a comparable small PR. Keep costly runs optional.
      Check for new required jobs, services, downloads or timing thresholds.
      On an idle machine the 38 changed or new test files took 37.3 s with two workers. The 31
      older ones took 31.5 s before, so 5.9 s were added. No workflow, lockfile or test
      configuration changed. In CI, PR 140 ran [the same 47 jobs](#what-a-small-pull-request-runs) as PR 137.
- [x] G04 (P0, needs G03). Compare matched scopes, selected jobs, test times, last finish and runner time.
      Separate local estimates from CI. Recheck after removing avoidable overhead.
      Evidence from the full runs of PR 137 and 140 in [the table](#what-a-small-pull-request-runs).
- [x] G05a (P0, needs A03b). Inspect packed files and dependency graph for duplicate data, benchmarks,
      unexpected modules and native dependencies.
      Evidence from `ebd62dc33`, `package-guides.test.ts`, `npm run package:types` and [the pack](#package-checks).
- [x] G05b (P0, needs G05a, F11). Verify size ceilings, single-file app, narrow imports and first site and demo
      loads. Fix growth without increasing ceilings.
      Evidence from `ebd62dc33`, `size:check`, `tools.test.ts`, `blocks.pw.ts`, `cdn.pw.ts` and `xray-memory.spec.ts`.
- [x] G06a (P0, needs G02, G05). Run focused checks and `npm run check` on the integrated tree. Check
      generated data, package, browser, site and smoke tests after fixes.
      At `a91be46dd` all 17 steps before the tests in `npm run check` passed. 13,210 fast tests passed and
      four were skipped. Site tests passed 71 cases in each of three browsers. CI at `582dd9bdb` passed all
      17 browser jobs. No library code changed after `582dd9bdb`.
- [x] G06b (P0, needs G06a). Match changed areas to required slow tests, lane types, capability checks and
      integrations. Record results and any inapplicable checks.
      At `a91be46dd` 570 slow tests and `npm run integrations:check` passed. CI at `582dd9bdb` passed the
      lane types, the clean checkouts on Node 22, 24 and 26, 12 of 13 image corpus
      jobs and JPEG XL conformance. The WebAssembly job for WebP with SIMD waited for its checkout there.
      Capability checks are among the 17 steps.

### H. Final checks

- [x] H01a (P0, needs G06). Verify current upstream changes are included. Run the README, examples and demos in a
      clean consumer of the local pack without workspace imports.
      `origin/main` was still `f3673534d` when PR 140 opened. The README, memory guide and release article
      examples ran as written from the pack of `582dd9bdb` in an empty folder, with no other package.
- [x] H01b (P0, needs H01a, E07). Identify the measured revision in every result. Rerun affected cells after
      behavior changes.
      Local results name `582dd9bdb` and hosted ones `c46713f30`. Commits after `c46713f30` changed library
      code only for the optional WebAssembly decoder, signs in PDF tables and details of size errors. The full
      local matrix ran again after the decoder change. The [sign check](#reading-tables) was timed on its own.
- [x] H02a (P0, needs H01). Independently test API compatibility, memory accounting, partial writes,
      cancellation, document answers and scientific values. Record reproducible findings and retest fixes.
      Separate reviews covered API compatibility, document answers and scientific values. The last one ran at
      `56b074da4`. All 406 random JPEG and PNG resizes passed with the exact bound and stopped before output
      with one byte less. Live buffers of 20 large jobs stayed below their bounds. After 26 failures and
      cancellations the next job gave the right file. Changing 25 returned arrays changed no later answer.
      The packed types passed for bundlers and NodeNext with browser types only. It found no blocker.
- [x] H02b (P0, needs H01). Review measurement claims, site usability, prose, package contents and CI cost.
      Reproduce unclear claims and verify corrections.
      Separate reviews covered the site, the docs, the package and the measurements. The last one recomputed
      705 pairs, 825 Lambda rows and 180 website rows. `56b074da4` corrects what it found.
- [x] H03 (P0, needs H02). Inspect the diff for unrelated changes, generated drift, private data, large or
      unlicensed files and release edits. Verify attribution and Unreleased notes.
      Checked at `56b074da4`. No version, dependency, workflow, lockfile or release pin changed. The three
      binary files are the two JPEG decoders built from this repository and a picture from our sample report.
      The checked text of all commits has no private paths or account data.
- [x] H04a (P0, needs H03). Match every P0 outcome to evidence or an exact blocker. Separate missed targets,
      deferrals and unrun services. Check failed rows remain visible.
      Every P0 item above names its evidence. [Missed goals](#missed-goals), [deferred work](#deferred-work),
      [known limits](#known-limits) and [hosted work](#optional-hosted-work) are listed apart. The website shows failed and skipped cells.
- [x] H04b (P0, needs H03). Start at the README in a clean install. Reproduce the main example and trace every
      positive claim to a result.
      The README example gave the documented file from the pack in an empty folder. Claims in the changelog
      and the article link to [the results](#results), the Lambda table or [the optimization log](../../benchmark/optimization-log.md).
- [x] H05 (P0, needs H04). Prepare one integrated review with this list, results, commands, screenshots, tests, CI
      impact, dependencies, limits and hosted status. Include corpus order if needed. Record the PR link after
      submission.
      [PR 140](https://github.com/PureJsImage/PureJsImage/pull/140) holds the whole milestone.
- [ ] H06 (P0, needs H05). Check required CI results on the final revision. Verify fixes on the same change.
      Identify prior failures or external blockers with evidence.

## Optional hosted work

Local runs cannot establish hosted limits or prices. The last column lists what is still to record.

| Service | Status | What to record |
| --- | --- | --- |
| [AWS Lambda](../../benchmark/aws-lambda/README.md#results) | Five trials of 11 jobs on 28 December 2026 with 128 to 1769 MB on x86_64 and 256 MB on arm64 | Concurrent requests, larger files and D31's 1024 MB |
| [Cloudflare Workers](../../benchmark/isolates/hosted/README.md) | Untested | D32 modes, CPU, overlap, output and provider limits |
| [Web servers](../../examples/image-endpoints/README.md) | Untested | Express, Next.js and Workers behind a login, with status, headers and picture |
| [Supabase](../../examples/deno-supabase/README.md) | Untested | Upload, JWT check, previews, storage rules, CPU and memory |
| [Hosted sandboxes](../../sandboxes/README.md) | Untested | D14 and D33 job, image, offline setup, process use and sandbox overhead |

## Known limits

- At 16 MB, isolated-vm cannot allocate the buffers for the sample citation and plane.
- Repeated TIFF planes can exceed a 128 MiB container, also with 0.32.0.
- With a tight `maxBytes`, a thumbnail can need a lower quality than with 0.32.0, because it
  keeps more color detail. The progressive Worker example went from quality 55 to 53.
- In a PDF table without lines between its columns, the reader can miss a minus far from its number:
  a typed one more than six text heights before or two after, a drawn one more than two away.
- Drawn signs are not checked beside type under 6 pixels in the page drawing. That is less than 5 points
  on an A3 page and about 10 points on an A1 page.
- A drawn sign can be missed when table lines are very close to the text, for example 10 point type in rows
  of 11.5 points, or 5.6 point type in rows of 8.4 points on an A3 page.
- A drawn line in the next cell can count as a sign when the border between the cells is pale and wide.
  The reader then withholds the value.
- A short line in the cell that touches its border can look like a minus. The reader then withholds the value.
- The PDF reader withholds some correct values when a separate sign stands beside them. In
  [1,008 random tables](#reading-tables) a question that names a row and a column gave 528 fewer
  sure answers than 0.32.0. Most of these numbers stood beside a separate plus.
- A sign that stands alone in a cell can be returned as text without its number or a warning.
  This also happens in 0.32.0.
- When a row name wraps on a page turned by 180 degrees, `find` can lose the unit of the heading. It warns.
- A JPEG profile between scans can stop a planned resize before output.
- A caller's sink can retain output. Its own exception has no byte count. Sent bytes may be irreversible.
- On larger inputs WebP, GIF and BMP read the first 256 KiB twice. AVIF and JPEG 2000 reread
  most of that prefix. The HDR reader read the whole file twice in the test.
- Samples can miss short or native allocations. Transfer can overlap execution.
- When an input is damaged, a sink's `abort` can get the error before the byte count is added to it.
  The error that the caller gets has the count.

## Missed goals

- The first PDF page in WebKit took 84 ms before and 89 ms now, slower in all five pairs.
  Warm pages were not slower. Profile the module start in WebKit.
- Peak RSS rose for three jobs. The 4K comparison went from 181 to 197 MiB, higher in four of
  five pairs. A scanned page went from 153 to 163 MiB and a TIFF plane in workerd from 143 to
  154 MiB, with changes in both directions. Check how long each decoded band stays live.
- In a 256 MiB cgroup, peak RSS of the PDF page ranged from 112 to 127 MiB with 0.32.0 and
  from 117 to 129 MiB now. The median of the paired changes was +7.5%.
- On Lambda with 1769 MB, the first TIFF call went from 357 to 407 ms. Warm calls showed no
  clear change. Find out which part of the first call takes longer.
- In one Bun citation pair, RSS rose by 78 MiB. Repeat with both citation imports.
- E03b met the goal for rows. Single cells missed it even with table reuse.
  Count repeated searches and crop draws before trying more reuse.

## Deferred work

- **D14** Install the package inside the real template images. The development machine had no access to a
  container engine, and the hosted templates need accounts. Revisit it when a maintainer builds one of
  the images from [the sandbox folder](../../sandboxes/README.md) or a service account is available.

## Open P0 items in order

1. **H06** Read the required CI results on the last commit of PR 140.
