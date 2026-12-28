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
  "message": "The resize needs 9398929 bytes, above maxManagedBytes (8388608).",
  "details": {
    "stage": "plan", "limit": "maxManagedBytes", "unit": "bytes",
    "allowed": 8388608, "required": 9398929, "bytesWritten": 0,
    "alternatives": [{ "change": "sink", "sameOutput": true, "requiredBytes": 5786737 }]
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
The two smaller examples predate the current selector. The last row is a recent scoped run.

| PR and change | Node test jobs | Browser jobs | Total jobs | Last to finish | Elapsed | Runner time |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [132, one JSON file](https://github.com/PureJsImage/PureJsImage/actions/runs/51635556364) | 0 | 4 | 6 | WebKit | 399 s | 593 s |
| [130, view fix and related files](https://github.com/PureJsImage/PureJsImage/actions/runs/51630860591) | 3 | 12 | 19 | CodeQL | 643 s | 4,179 s |
| [139, example and sandbox updates](https://github.com/PureJsImage/PureJsImage/actions/runs/52233856735) | 3 | 5 | 13 | CodeQL | 436 s | 1,750 s |

Changes to `sandboxes/` also run [Sandbox installs](https://github.com/PureJsImage/PureJsImage/actions/runs/52233856729).
For PR 139 the seven jobs ran in parallel with CI and took 54 s elapsed and 226 runner seconds.

With the [main check records](https://github.com/PureJsImage/PureJsImage/actions/runs/52234038272)
for this commit, a change to `tests/working-memory.test.ts` selects one Node test job on each
of 22, 24 and 26, four browser jobs and CodeQL in addition to the two regular jobs.
A change to `src/errors.ts` selects 1,307 of 1,421 Node files and browser cases.
It also selects all seven Imazen formats, all three WASM formats, JPEG XL smoke, integrations,
benchmark types and the measurement demos. The selector still skips 114 cases.
These are selections only. The change in elapsed time for this milestone is unknown.

[Selection](../../scripts/ci-select.ts) runs all tests for changes to root `.nvmrc`, `.npmrc`,
`tsconfig*.json`, `scripts/ci-*`, `.github/workflows/ci.yml`, dependencies or other root package
settings such as exports. Local package version bumps alone stay scoped. The only npm scripts
that force a full run are `build`, `measurement:build-id:check`, `test:all` and `browser:test`.
A new benchmark command alone stays scoped. [CI](../ci.md) also selects everything without
a usable record. CodeQL checks the PR diff independently.

## Results

Ordinary jobs are as fast as in 0.32.0 and use about the same process memory.
Callers can now set a buffer limit. More jobs work without web APIs. Repeated questions
run faster, and the PDF module is smaller. [Two memory increases](#missed-goals) need attention.

### Paired results

On 28 December 2026 we compared 0.32.0 → `1cbdc67d4` on an idle Intel i7-10700 with
Linux 7.0. Times and peak RSS are medians. Where pairs went both ways, brackets show the
smallest and largest change within a pair, in the same units. RSS includes startup.
Deno and the browsers did not report process RSS.

| Job | Runtime | First ms | Warm ms | Peak RSS MiB | Pairs | Result |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| JPEG | Node | 345 → 346 [-4.4, +5.5] | 312 → 316 [-5.2, +20.1] | 108 → 107 [-1.2, +0.2] | 5 | 83,318 bytes |
| JPEG, `convert` | Node | 360.2 → 358.2 [-3, +2.5] | 312.2 → 313.3 [-2.3, +6.8] | 174 → 171.1 | 5 | Faster import |
| Progressive JPEG | Node | 203.8 → 199.3 [-28.5, +6.6] | 158.6 → 155.5 [-9.8, +3.9] | 110.2 → 110.3 [-0.2, +1.3] | 5 | 37,517 bytes |
| PNG, alpha | Node | 72.1 → 71.4 [-2.5, +1.4] | 34.7 → 33.8 [-4.7, +0.9] | 106.4 → 105.1 | 5 | 1,914 bytes |
| WebP | Node | 215.2 → 215.4 [-22.3, +4.9] | 176.9 → 176.4 [-2.1, +3.9] | 99.1 → 99.5 | 5 | 14,488 bytes |
| PDF page | Node | 85.9 → 87.4 [-2.5, +4] | 27.8 → 28.1 | 119.8 → 119.3 [-0.7, +3.5] | 5 | Pixels match |
| Citation | Node | 147.3 → 145.5 [-5.7, +1.4] | 34.7 → 34.7 [-1.6, +1.1] | 174 → 174.7 | 5 | Crop matches |
| Citation | Bun | 146.3 → 148.1 [-2.5, +23] | 67.7 → 67.9 [-11.1, +3.6] | 109.8 → 112.1 | 12 | RSS up in all 12 |
| TIFF plane | Node | 76.9 → 77.5 [-0.9, +2.2] | 52.1 → 52.1 [-14.5, +3.8] | 134.5 → 135.6 [-29.7, +35.8] | 5 | Sum matches |
| TIFF plane | Node imports | 94 → 93.1 [-11.6, +3.6] | 52.4 → 56.1 [-5.1, +7.1] | 141.3 → 156.5 [-6.8, +17.8] | 12 | RSS up in 11 |
| JPEG | Deno | 290.5 → 290.8 [-6.2, +2] | 259.4 → 260.4 [-2.5, +5.1] | n/a | 5 | Same digest |
| JPEG | workerd | 311.2 → 311.6 [-10.2, +1.6] | 280 → 281.5 [-2.6, +7.4] | 115.6 → 115.3 [-1.7, +0.5] | 5 | Same digest |
| JPEG | Chrome | 301.2 → 301.2 [-3.4, +13.7] | 270.1 → 268.2 [-3, +4.2] | n/a | 5 | Same digest |
| JPEG | Firefox | 380 → 376 [-6, +1] | 350 → 347 [-7, +9] | n/a | 5 | Same digest |
| JPEG | WebKit | 274 → 277 [-4, +6] | 227 → 225 [-28, +4] | n/a | 5 | Same digest |
| Repeated rows | Node | 5606 → 1142 | 5216 → 837 | 270 → 236 | 5 | 120 answers |
| Varied rows | Node | 5569 → 1430 | 5184 → 1083 | 270 → 247 | 5 | 120 answers |
| Single cells | Node | 989 → 701 | 736 → 442 | 225 → 216 [-15.8, +0.4] | 5 | 12 answers |

The [runner](../../benchmark/isolates/README.md#compare-builds) alternated the npm archive
and the checkout. Each fresh process made two calls. Import time was measured separately.
Direct workerd requests include transport. Node 26.15.1 ran browser modules except for
`node-public` (Node imports). The other hosts used Deno 2.9.9, Bun 1.4.0, workerd
1.20261208.1, Chrome 159, Firefox 157 and WebKit 27.2. JPEG means Old Faithful at 800 px.
All 619 successful runner pairs matched on input, answer and recorded output size.
The [checks](../../benchmark/isolates/README.md#check-the-answers) compare decoded PNG pixels.
The [last three rows](#reading-tables) used separate source builds and four batches per process.

To repeat, build the checkout and set `BASELINE` to the 0.32.0 npm archive.
Follow the [setup instructions](../../benchmark/isolates/README.md#quick-answer).

```sh
npm run bench:isolates -- --baseline "$BASELINE" --checkout . --trials 5 --calls 2 --full
```

Replace `--full` with `--jobs thumbnail,progressive,png-alpha,webp --modes node` for
the image comparison. Add `--convenience` to `--jobs thumbnail --modes node` for
`convert`. Repeat `--jobs plane --modes node-public` and `--jobs cite --modes bun`
with `--trials 12` for the two extra checks. The full run kept failures and exited 1.

### The same photo at two limits

At quality 80 the JPEG needs a reservation of 9,398,929 bytes to collect the result
or 5,786,737 to drain it. At 8 MiB collection failed with zero writes. The sink gave
the same 83,318 bytes as collection at 16 MiB. The [limit](../image-memory.md#which-limit-applies)
covers library buffers. It does not reduce process RSS.

### Exact limits and live buffers

At `285b28453`, 101 JPEGs and 130 PNGs matched ordinary output at the exact bound for
both collection and draining. One byte below each bound, all 231 inputs gave
`LIMIT_EXCEEDED`. No sink received a chunk. The check compared SHA-256 after joining the
drained chunks. It counted only inputs with a known bound that converted successfully
without a limit. See [the supported resizes](../image-memory.md#which-resizes-have-a-bound).

The reservation is generous. Each of five trials at `1cbdc67d4` gave the same counts in bytes.

| Request | Reserved | Largest live sample |
| --- | ---: | ---: |
| Old Faithful, collect | 9,398,929 | 2,073,447 |
| Old Faithful, drain | 5,786,737 | 1,996,296 |
| 3072 × 2048 transparent PNG to 384 × 256, collect | 4,917,530 | 1,116,357 |
| Same PNG, drain | 3,995,354 | 1,116,349 |

Run `npm run bench:isolates -- --managed --jobs thumbnail,thumbnail-sink,png-alpha,png-alpha-sink`.
Each process samples after forced garbage collection at reads, writes and return. It counts
each observed backing store once and excludes caller input. Short peaks can escape sampling.
Some views expose runtime storage. Do not use these samples as a safe limit or as process RSS.

For a progressive JPEG with a late ICC profile, the plan at width 129 px gave `fits` at
5,158,148 bytes collected and 5,035,476 bytes drained. Both calls refused before writing.
Ordinary conversion produced 5,719 bytes. The [guide](../image-memory.md#when-to-stop)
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
control, 20 host settings and five trials. Of 500 timing rows per build, 425 passed in
0.32.0 and 490 at `1cbdc67d4`. All failures were on hosts without web APIs.

- The [Node VM](../../benchmark/isolates/hosts/context.ts) and isolated-vm 7.0.3 at
  32, 64 and 128 MB gained PDF rendering, citation and TIFF. Streaming compression and
  decompression now work without added globals.
- At 16 MB the thumbnail and page passed. Citation and TIFF failed to allocate an array
  buffer in all five trials each. Set `PJI_ISOLATED_VM` to the installed package directory
  to include these settings.
- All three workerd modes, browser pages, the Chrome worker and Linux cgroups at
  128, 256, 512 and 1024 MiB passed. On Node the empty control started at 80.2 MiB RSS
  and peaked at 80.3 MiB on the candidate.

For the same citation and crop, five separate memory trials sampled median guest and host
peaks of 29.6 and 13.3 MiB with embedded code. A binding used 0.8 and 23.5 MiB.
Median workerd peak RSS in timing trials was 190.7 and 168.8 MiB respectively.
The [binding checks](../../benchmark/isolates/README.md#check-the-binding-with-two-callers)
explain the transport costs.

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
ESM on Node 26.15.1. The 150-page filing took two public page operations and read 1,852,116
bytes to find and draw the BNSF row on page 55. The ambiguous fan reading returned both
labels and a crop. Preparing a 768 × 512 JPEG used 66,521 of the requested 100,000 bytes.

The TIFF test read a 64 × 64 region of a 4096 × 4096 Gray16 image. Four reads starting at
0, 0, 309,906 and 351,488 took 4, 4,096, 5,198 and 5,196 bytes. That makes 14,494 of
664,517 bytes, including four repeated bytes. The 4,096 values summed to 137,226,496.
The maximum was 35,092. The preview matched in all channels.

### First use of the package

Four trials used the pack from `91baba655`. Each started in an empty folder with the pack,
one input and a request that named no API. Each used the installed instructions, guides
and local commands. All commands stayed in the folder. We scored the files and commands
after submission. No trial retried with a different request. No monetary cost was recorded.

| First attempt | Result | Elapsed | Commands |
| --- | --- | ---: | ---: |
| Old Faithful, 800 px, quality 80, 8 MiB | Planned first and drained 83,318 bytes. SHA-256 started with `903e780b`. | 74 s | 11 |
| Same request, 3,000,000 bytes | Stopped without a file. Reported 5,786,737 bytes required. | 83 s | 13 |
| Interlaced PNG, 480 px, 8 MiB | Got `unknown`, wrote nothing and requested a non-interlaced PNG. | 65 s | 11 |
| Raman map, no plane selected | Showed all four planes and all 24 correct values. Explained the choice. | 155 s | 17 |

### Browser checks

The [live example](../../docs-astro/src/scripts/image-memory-worker.ts) checks JPEG and PNG.
The [results page](../../docs-astro/src/data/runtime-results.json) at `d63d7ac01` covers
`1cbdc67d4` alone. Three trials with three calls each gave 138 successful timing rows,
six allocation failures at 16 MB and 36 separate memory rows.

### Package checks

At `efb761bea`, the pack contained 4,102 paths and 109 export keys. No benchmarks, fixture
images, native add-ons or runtime dependencies appeared. The packed conversion and citation
guides used 10,217 and 10,234 bytes of 10,240 each. The [one-file app](../../tests/tools.test.ts)
used 349,109 gzip bytes. It must stay below 350,000.

### Browser memory and startup

[Six alternating Chrome 159 pairs](../../benchmark/png/resize-memory.md) resized the 2560 × 1664
wiki screenshot to width 800. Median sampled live backing storage for collection fell from
8.08 to 1.66 MB. Sampling followed forced collection at stream reads and excluded the input.
The encoded bytes matched. The change limits writes to the browser inflater for large compact
images. Process RSS showed no reliable drop. CPU results varied with load.

An independent replay compared `ea790859e` with 0.32.0 on 120 generated PNGs. It varied
color type, depth, transparency and interlacing. Full and cropped conversions gave matching
encoded results for 104 files. Both builds returned the same errors on the other 16.

For the thumbnail, loading `convert` took 136.9 → 130.8 ms. The paired changes
ranged from -8.3 to +22.8 ms. The candidate loaded faster in 29 of 30 pairs across
six conversions. Median load times fell by 4 to 6% and peak RSS by 1 to 3%.
The narrow JPEG import took 11.2 → 11.6 ms (-0.08 to +0.79 ms per pair).

The new public import `purejsimage/cite/pdf` awaits maintainer approval. At `1cbdc67d4`
the same [citation job](../../examples/cloudflare-dynamic-worker/module.ts) used
1,758,676 minified bytes for PDFs and 5,555,885 for general citation.
The [browser declaration check](../../scripts/check-package-types.ts) passes a
`FileList` to both. The [PDF tests](../../tests/cite-pdf.test.ts) direct spectral
measurements to the general entry.

### Reading tables

These [counts](../../tests/read-tables.test.ts) exclude answers with warnings. The first
column of each comparison uses 0.32.0. The second uses `1cbdc67d4`.

| Set | Wrong before | Wrong after | Right before | Right after |
| --- | ---: | ---: | ---: | ---: |
| 360 tables, 10,280 cells | 3 | 0 | 8,291 | 8,288 |
| 60 reports, 2,859 cells | 2 | 0 | 1,389 | 1,390 |
| Same reports, `each: "row"` | 1 | 0 | 576 | 574 |
| Same reports, named row column | 11 | 0 | 614 | 611 |

The first two sets still had 4 and 380 wrong answers with warnings. The last sign fix
preserved the counts. Across 215 more files, 56 numbers that 0.32.0 read as positive without
warning now say `look`. No new sign error went unmarked in this set.

- In 0.32.0 a separate minus beside `23.41` could disappear, leaving a positive reading.
  Now a [separate sign](../../tests/collect-limits.test.ts) leaves the text and a warning.
  There is no `value` or limit comparison. When the sign is part of the cell text, as in
  `(30)` or `<5`, `value` keeps those words.
- Repeated row and named questions return independent pictures and citations. Changing the
  first PNG no longer changes the second. Its first byte stays 137.

For the [paired results](#paired-results), each batch asked 12 questions on page 55 of
[the 2024 Berkshire Hathaway report](../../benchmark/isolates/README.md#use-the-optional-filing).
Row lists cycled through 2024, 2023 and 2022 four times. The second set varied nearby text.
The third asked for individual cells. Each pair ran the 0.32.0 source first. Warm time is
the median of three batches after the first. Answer hashes matched across all batches.
The first batch also matched on crop hashes. The answer check omitted `value` for text
starting with `(`. Separate sign tests cover that case.

Warm repeated rows took 83.5 to 84.5% less time. Varying the nearby text also beat the
50% goal in every pair. Single cells saved 40% by the warm medians.

## Progress

P0 marks required work. P1 is the next priority. P2 and hosted measurements are optional.
At `d63d7ac01`, 112 of 132 items have evidence for the full outcome. Open items say what remains.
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
      Evidence from `1cbdc67d4`, `collect-limits.test.ts`, `collect-over-pages.test.ts` and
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
      Evidence from `2f12b1ff1`, `check.mts` and [15 timing rows](#what-ran-in-each-host).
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
      `a10139d11` and `run.test.ts` cover a staged job. Verify installation inside the actual template images.
- [ ] D15 (P1, needs D31, D32). Run handlers locally and verify the deployment instructions against their
      inputs and outputs. List live runs separately.
      D31 and D32 cover local handlers and instructions. Check the full deployment inputs and outputs
      together.
- [ ] D16 (P2, needs D17). Test one unresolved compatibility question on another available JS host. Record the
      version and answer without adding required tools.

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
- [ ] D23a (P1, needs D25, D17). Check a WebP thumbnail and one selected animation frame with optional
      acceleration measured separately.
      Both default jobs passed at `460fb0282`. Measure the optional accelerator separately.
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
- [ ] D27a (P0, needs D26). Use fresh processes for high-water trials. Include idle and empty controls.
      Separate startup, input, first and warm compute, transfer and total time.
      At `1cbdc67d4` upload still overlaps workerd execution. Browser and bare V8 transfers lack separate times.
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
      Evidence from `1cbdc67d4`, `matrix.test.mts`, [paired results](#paired-results) and
      [all failures](#what-ran-in-each-host).
- [x] D29b (P0, needs D29a). Repeat significant improvements on the integrated build and disclose variation.
      Keep pilots separate.
      Evidence from `1cbdc67d4`, `matrix.test.mts` and [the repeats](#paired-results). The earlier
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
- [ ] E02b (P1, needs E02a, D29). Reduce measured peak memory or median CPU by at least 20% on one ordinary
      web job. Check the other metric and output too.
      The [paired PNG run](#missed-goals) missed 20% for both CPU and peak RSS.
- [x] E03a (P0, needs E01a, D21b). Bound table reuse for `each: "row"` within one job. Check one and many
      questions, same page number in different files, changed options, abort, ambiguity and memory after
      disposal.
      Evidence from `28fb0ce0c`, `887a819a4` and `collect-over-pages.test.ts`. Repeated row answers keep
      independent pictures and citations. See [the batch checks](#reading-tables).
- [x] E03b (P1, needs E03a, D29). Halve the time for repeated questions on a real report page with the same
      answers.
      Evidence from `1cbdc67d4`, `collect-over-pages.test.ts` and [five pairs](#reading-tables).
- [x] E04a (P0, needs E01a). Trace JPEG, PDF rendering, citation, commands and conversion imports. Explain the
      size difference between page and citation. Separate transfer, code, startup and operation memory.
      Evidence from `78bba5c80`, `tools.test.ts` and [the import profiles](#browser-memory-and-startup).
- [x] E04b (P0, needs E04a). Test narrower existing imports. Check fallback, single-file dynamic use and
      public exports before retaining a change.
      Evidence from `98497b16c`, `54d751ab9`, `cite-pdf.test.ts`, `tools.test.ts` and `cite.pw.ts`. The new import
      awaits approval.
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
      Evidence from `1cbdc67d4`, `matrix.test.mts`, [the comparison](#paired-results) and
      [regressions](#missed-goals).
- [x] E07b (P0, needs E07a). Check orientation, ICC, alpha, depth, numbers, text and crop meaning. For missed
      targets give the attempted change, bottleneck and next experiment.
      Evidence from `1cbdc67d4`, `working-memory.test.ts`, `png.test.ts`, `metadata-preservation.test.ts`,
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
      on the [recorded data](../../docs-astro/src/data/runtime-results.json) in `d63d7ac01`.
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
- [ ] F14 (P0, needs E07, F08). Check whether an article adds measured evidence. If so, show photo and citation
      code, remaining failures and unreleased status. Otherwise record why it was omitted.
      Decide whether the paired results warrant an article.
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
- [ ] G03 (P0, needs G01, G02). Target less than 10 s added to a comparable small PR. Keep costly runs optional.
      Check for new required jobs, services, downloads or timing thresholds.
- [ ] G04 (P0, needs G03). Compare matched scopes, selected jobs, test times, last finish and runner time.
      Separate local estimates from CI. Recheck after removing avoidable overhead.
- [x] G05a (P0, needs A03b). Inspect packed files and dependency graph for duplicate data, benchmarks,
      unexpected modules and native dependencies.
      Evidence from `02a7f0202`, `package-guides.test.ts` and [the local archive](#package-checks).
- [x] G05b (P0, needs G05a, F11). Verify size ceilings, single-file app, narrow imports and first site and demo
      loads. Fix growth without increasing ceilings.
      Evidence from `cd7dc1465`, `2ad499c32`, `02a7f0202`, `tools.test.ts`, `xray-memory.spec.ts` and the
      [size checks](#package-checks). Verify the refreshed metrics under G06a.
- [ ] G06a (P0, needs G02, G05). Run focused checks and `npm run check` on the integrated tree. Check
      generated data, package, browser, site and smoke tests after fixes.
      `a6f5386b0` passed all 16 cases in `release-wording.test.ts` and `format-cost.test.ts`.
      Check generated metrics against the build and repeat the full checks.
- [ ] G06b (P0, needs G06a). Match changed areas to required slow tests, lane types, capability checks and
      integrations. Record results and any inapplicable checks.

### H. Final checks

- [ ] H01a (P0, needs G06). Verify current upstream changes are included. Run the README, examples and demos in a
      clean consumer of the local pack without workspace imports.
- [ ] H01b (P0, needs H01a, E07). Identify the measured revision in every result. Rerun affected cells after
      behavior changes.
- [ ] H02a (P0, needs H01). Independently test API compatibility, memory accounting, partial writes,
      cancellation, document answers and scientific values. Record reproducible findings and retest fixes.
      Finish the memory review and independently recheck signs, picture ownership and browser types.
- [ ] H02b (P0, needs H01). Review measurement claims, site usability, prose, package contents and CI cost.
      Reproduce unclear claims and verify corrections.
- [ ] H03 (P0, needs H02). Inspect the diff for unrelated changes, generated drift, private data, large or
      unlicensed files and release edits. Verify attribution and Unreleased notes.
- [ ] H04a (P0, needs H03). Match every P0 outcome to evidence or an exact blocker. Separate missed targets,
      deferrals and unrun services. Check failed rows remain visible.
- [ ] H04b (P0, needs H03). Start at the README in a clean install. Reproduce the main example and trace every
      positive claim to a result.
- [ ] H05 (P0, needs H04). Prepare one integrated review with this list, results, commands, screenshots, tests, CI
      impact, dependencies, limits and hosted status. Include corpus order if needed. Record the PR link after
      submission.
- [ ] H06 (P0, needs H05). Check required CI results on the final revision. Verify fixes on the same change.
      Identify prior failures or external blockers with evidence.

## Optional hosted work

Local runs cannot establish hosted limits or prices.

| Service | Status | What to record |
| --- | --- | --- |
| [AWS Lambda](../../benchmark/aws-lambda/README.md) | Untested | D31 tiers, region, architecture, runtime, package size, init, billed duration, reuse, peak memory, errors and storage time |
| [Cloudflare Workers](../../benchmark/isolates/hosted/README.md) | Untested | D32 modes, CPU, overlap, output and provider limits |
| [Hosted sandboxes](../../sandboxes/README.md) | Untested | D14 and D33 job, image, offline setup, process use and sandbox overhead |

## Known limits

- At 16 MB, isolated-vm cannot allocate the buffers for the sample citation and plane.
- The sign check can miss text beyond six text heights to the left and drawn strokes beyond two.
- A JPEG profile between scans can stop a planned resize before output.
- A caller's sink can retain output. Its own exception has no byte count. Sent bytes may be irreversible.
- On larger inputs WebP, GIF and BMP read the first 256 KiB twice. AVIF and JPEG 2000 reread
  most of that prefix. The HDR reader read the whole file twice in the test.
- Samples can miss short or native allocations. Transfer can overlap execution.

## Missed goals

- With Node imports, two TIFF calls raised peak RSS by a median 16.3 MiB per pair.
  Ten pairs with one call gave +1.5 MiB [-1.3, +2.9]. Ten pairs with six calls gave
  +5.1 MiB [-4.6, +17.4]. A 16 MiB picture could live until a later garbage collection.
  Trace its lifetime across calls to check.
- Bun citation used about 2% more RSS. Time varied both ways. Compare the PDF import
  with general citation on the same crop.
- The narrow JPEG import took about 0.4 ms longer. Time the shared checks at load.
- E02b missed the 20% goal. Limiting PNG inflater writes cut sampled browser storage.
  Node CPU for two alpha resizes went from 188 to 184 ms. Peak RSS barely changed.
  Sample live rows and native inflater storage together on the same large screenshot.
- E03b met the goal for rows. Single cells missed it even with table reuse.
  Count repeated searches and crop draws before trying more reuse.
- G03 needs comparable CI runs. G06a needs full checks with current metrics.

## Deferred work

No P1 or P2 decision yet. Give each deferred item an ID, a reason and a condition for revisiting it.

## Open P0 items in order

1. **D27a** Separate transfer time from execution in workerd, browsers and bare V8.
2. **G03** Check the extra time and required jobs on a comparable small change.
3. **G04** Compare matched CI selections and elapsed and runner time.
4. **G06a** Verify generated data and run the integrated checks.
5. **G06b** Complete the additional checks selected by the changed modules.
6. **F14** Decide whether the results support a separate article.
7. **H01a** Check the latest tree and run the examples from a clean pack.
8. **H01b** Match every result to its revision and rerun affected cases.
9. **H02a** Finish independent memory and correctness reviews and retest findings.
10. **H02b** Review evidence, usability, package contents and CI cost independently.
11. **H03** Check the final diff, rights, generated files and release notes.
12. **H04a** Account for every P0 outcome, failed row and external blocker.
13. **H04b** Reproduce the README example and trace each positive claim.
14. **H05** Prepare the integrated review with results, limits and screenshots.
15. **H06** Verify required CI on the final revision and recheck fixes.
