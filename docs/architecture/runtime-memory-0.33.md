# Will this image job fit? The plan for 0.33

## Goal

- Resize a large upload on a small server with the usual call.
- Let a caller set a limit on the buffers PureJsImage allocates.
- Show when writing to a sink saves enough space to keep the same image.
- Explain when the job cannot start and what the caller can do next.
- Let a reader repeat the measurement in a sandbox, browser or server.

This work is unreleased. It follows [Answers that can be checked](evidence.md#for-the-next-cycle).
The checkout supports a managed limit for JPEG to JPEG. See the [first results](#first-results)
and [open work](#progress). Use the [roadmap](../../ROADMAP.md) for other work.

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

Here `file` can be read again and `sink` drains each chunk. For a one-shot source call `convert`
directly. It opens the source once and checks the actual request itself. The plan reads metadata
without decoding pixels. The default destination is `collect`.

`plan.managedMemory` gives the `status`, `destination`, `maxBytes`, a list of `buffers` and a short
`reason`. Each `WorkingMemoryBuffer` names its kind, byte count and outputs.

| Status | What the caller knows | What conversion does |
| --- | --- | --- |
| `fits` | The upper bound `requiredBytes` is within the limit. | Start the requested operation. |
| `over` | The bound exceeds the limit. | Refuse with `LIMIT_EXCEEDED` before writing. |
| `unknown` | There is no bound. Only a partial `countedBytes` may be available. | Refuse with `UNSUPPORTED_OPERATION` before writing. |

The bound covers buffers allocated by the library for one conversion. Allow extra space for input
owned by the caller, bytes the sink keeps, code, JS objects, runtime services such as
`CompressionStream` and other calls. Use a separate process measurement to size a server.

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

The optional `ImageErrorDetails` fields describe the failure. Stages are `open`, `plan`, `decode`,
`transform`, `encode` and `write`. Limits use bytes, pixels, frames or steps. An unknown bound
gives `stage: "plan"`, the limit name and allowed bytes. Omit `required` and give the reason in
the message. Name an absent global in `missing`. After a failed write, report the bytes already
passed to the sink. Changing the picture needs the caller's consent.

### 3. Keep the same inputs across hosts

Use the same browser module for each comparison and measure loading it alone too.
Check these [inputs](../../benchmark/isolates/inputs.mts) before a run. The sizes and SHA-256
prefixes below matched on Node 26.15.1. Save full hashes with the results.

| Job | Input | Bytes | SHA-256 prefix | Check on every call |
| --- | --- | ---: | --- | --- |
| `thumbnail` | [Old Faithful](../../benchmark/agent-tasks/inputs/geyser.jpg), 6000 × 4000 | 1,534,636 | `a0350082` | 800 × 533 JPEG and pinned digest. Use the [default JPEG setting](../../examples/cloudflare-dynamic-worker/jobs/thumbnail.ts) here. |
| `page` | Generated two-row report | 768 | `68bb0466` | Page 1, 800 × 400 RGBA and page notes. |
| `cite` | Same report | 768 | `68bb0466` | 23.4 dBm at 5.8 GHz, page, position, warnings and 279 × 45 crop. |
| `plane` | 24-plane Deflate TIFF | 348,510 | `bda94132` | Second 2048 × 2048 plane, sample values and red sum 270,532,608. |

One file per run uses `schema: "purejsimage.runtime-matrix/1"`. Each row covers one trial and
one pass. These excerpts illustrate a completed call and a failed call. They show the
shape of the data only. Times are in ms and byte counts are integers.

```json
[
  {
    "job": "cite", "mode": "binding", "trial": 1, "pass": "memory",
    "location": "local", "status": "ok", "expected": true, "reason": null,
    "api": "purejsimage/cite", "destination": "collect", "settings": { "calls": 1 },
    "timing": { "loadMs": null, "firstMs": null, "warmMs": [] },
    "memory": { "guestSampleBytes": 807403, "hostSampleBytes": 24431820, "processPeakRssBytes": null },
    "unavailable": { "processPeakRssBytes": "Measured in the time pass" }
  },
  {
    "job": "page", "mode": "isolated-vm", "trial": 1, "pass": "time",
    "location": "local", "status": "failed", "expected": false,
    "reason": "Provide TextDecoder to read image metadata.", "timing": null, "memory": null, "unavailable": {}
  }
]
```

An adapter takes `MODE JOB CALLS PASS`. Its last line is JSON with timing, memory, one check per
call and versions, or an error with code, message and optional missing API. The runner checks
the answers. Missing readings use `null` with a reason. Keep process peak RSS, managed buffers,
host and guest samples separate. Their peaks can occur at different times.

## Starting measurements

### A photo with a 1 MiB inspection limit

With the installed 0.32.0 package, pass Old Faithful as bytes to `explainConvert` and `convert`.
Use the recipe in decision 1 and collect the output. Repeat with
`{ limits: { maxWorkingBytes: 1048576 } }` as the third argument.
Both plans gave `decoderBytes: null`, `outputPixelBytes: 1279200` and `wholePicture: false`.
Both conversions wrote the same 800 × 533 JPEG of 83,318 bytes (SHA-256 prefix `903e780b`).

The [inspection limit](../../src/inspect/limits.ts) allows a decoder to stream rows even when
the whole picture would exceed that limit. The [photo plan](../../src/convert/photo.ts) gives
the size of the output pixels. That size says little about how many rows are live at once.
The [JPEG planner](../../src/working-memory.ts) already counts bands, coefficients and collection.
[Existing tests](../../tests/working-memory.test.ts) cover sinks and earlier variant outputs.
The released high-level conversion did not check that bound. See [the new checks](#the-same-photo-at-two-limits).

### What we can reuse

| Area | Existing check | Gap |
| --- | --- | --- |
| [Ordinary images](../../benchmark/ordinary/README.md) | `npm run bench:ordinary` checks uploads, attachments and every RGBA byte of a 3840 × 2880 screenshot. | The screenshot stays at the same size. Add a transparent downscale. |
| [Agent tasks](../../benchmark/agent-tasks/README.md) | `node benchmark/agent-tasks/run.ts practice DIR` grades correct and wrong submissions for 20 tasks. | A file grade cannot explain why a caller retried or stopped. |
| [Isolates](../../benchmark/isolates/README.md) | `node benchmark/isolates/run.mts cite` checks both designs in separate load, timing and memory passes. | Keep this comparison and add a short run across hosts. |
| [Sandbox install](../../sandboxes/install.sh) | `--tarball` and `--integrity` install a local pack. [The offline check](../../sandboxes/check.sh) opens an image and a PDF. | The templates use the released pin. Test the candidate archive separately. |
| [Lambda](../../benchmark/aws-lambda/handler.ts) | The handler records input, compute and validation times for JPEG and PNG inputs. | It imports sources and reads S3. A packed local test also needs JPEG to JPEG and a PDF page. |

### Checks before the change

On [f3673534d](https://github.com/PureJsImage/PureJsImage/commit/f3673534d4a73c35647d7a344f21ecbd68106f6d)
with Node 26.15.1, the 17 steps before `npm test` in `npm run check` passed when split up.
Build before typechecking. Several benchmark files import `dist`. The same project contract that
CI runs in its clean checkout passed all 49 tests. Six focused suites passed 62 more tests,
including the optional Chrome scoring check. This sample covers only part of the fast tier.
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

## First results

This check covers the integrated code through `9a978f8c2`. Most measurements below describe
individual changes. The full comparison against the released package is still open.

### The same photo at two limits

Old Faithful, automatic orientation, width 800, JPEG quality 80. These are upper bounds in
bytes for one operation. The [limit table](../convert.md#which-limit-applies) explains the scope.

| Request | Collect | Drain to a sink | At 8 MiB |
| --- | ---: | ---: | --- |
| 0.32.0 JPEG pass, `explainImage` and `encodeWithBudget` | 14,962,420 | 4,509,428 | Only the sink fits |
| First whole conversion, `c118e41ab` | 16,541,529 | 6,088,537 | Only the sink fits |
| Tighter whole conversion, `d2aa78aab` | 9,398,929 | 5,786,737 | Only the sink fits |

The first conversion bound added 1,579,109 bytes for probes, metadata and reads. The tighter estimate
uses the JPEG quantization and scan codes to bound the encoder and both copies of collected
output. At 16 MiB both destinations gave the 83,318-byte result above. At 8 MiB the sink
gave the same digest and collection wrote nothing. The lower reservation alone tells us
nothing about process memory.

### What ran in each host

The first [local matrix](../../benchmark/isolates/README.md) used checkout fingerprint
`2ef3365ab2e0` on Linux x64. Each of 20 configurations requested two calls for the empty control and
each job. The counts below are timing rows, one per configuration and job. The runner
checked both calls on successful rows. The 88 correct rows include 20 empty controls.

| Hosts | Correct rows | What failed |
| --- | ---: | --- |
| Node 26.15.1, public imports and browser module, Deno 2.9.9 and Bun 1.4.0 | 20/20 | None |
| Local workerd 1.20261208.1, direct, embedded and binding | 15/15 | None |
| Node VM with the globals listed in [context.ts](../../benchmark/isolates/hosts/context.ts) | 5/5 | None |
| External isolated-vm 7.0.3 at 16, 32, 64 and 128 MB | 8/20 | Page and citation lacked `TextDecoder`. Plane failed allocation at 16 MB and lacked `DecompressionStream` at the other settings. |
| Chrome 159 page and dedicated Web Worker, Firefox 157 and WebKit 27.2 | 20/20 | None after fixing the local Chrome launch path |
| Linux cgroups at 128, 256, 512 and 1024 MiB | 20/20 | None |

The [raw V8 adapter](../../benchmark/isolates/hosts/isolated.ts) added no globals. The thumbnail
matched the pinned result at every setting. This does not establish a minimum. To repeat,
set `PJI_ISOLATED_VM` to the separately installed package directory and run
`npm run bench:isolates -- --jobs all --modes isolated-vm --no-instrument` after the build.
Check the rows even on a nonzero exit. At `9a978f8c2` the repeat saved all 20 rows
and exited 1 with the same 12 failures.

In [one recorded citation comparison](../../benchmark/isolates/site.json), the embedded design
sampled 29.3 MiB in the guest and 13.2 MiB in its host. Calling a fixed binding sampled 0.8 MiB
and 23.5 MiB respectively. The separate timing processes peaked at 194.2 and 174.3 MiB RSS.
Both designs returned the same answer and crop. These samples cannot predict a hosted limit.

### How long the checks took

On `9a978f8c2` with Node 26.15.1, run `npm run bench:isolates --` with each set of options.
These are elapsed seconds from `/usr/bin/time -p` on a shared machine after building once.
All 12 citation rows matched the same answer and crop digest. The
[seven-round test](../../benchmark/isolates/README.md#run-the-seven-round-dynamic-worker-benchmark)
remains available for comparisons.

| Options | Elapsed seconds |
| --- | ---: |
| `--smoke` | 1.06 |
| `--jobs cite --modes agent,binding` | 4.84, 6.71, 6.88 |
| `--jobs all --modes node,node-public` | 6.31 |
| `--stress` | 8.42 |

### Long-lived and limited hosts

In the [stress run](../../benchmark/isolates/stress.mts), the same local Dynamic Worker handled
50 warm calls and 100 sequential images. The guest call count reached 160. No requests remained
active between stages. Both instance IDs stayed the same. Up to four reads overlapped.
JPEG processing stayed serial. Cancelling one request spared its neighbor. The fifth concurrent
upload received HTTP 429. Process RSS reached 182.2 MiB. Check retention over a longer run.

The [local handler](../../benchmark/aws-lambda/README.md) used an archive with SHA-256 prefix
`7815ca59387f` on Linux x64 and Node 26.15.1. It resized Old Faithful and a 4000 × 3000 RGBA
gradient to JPEG and drew the report page as PNG. Each combination ran in three fresh processes,
two calls each, with a one CPU quota and no swap. All 108 calls passed across 128, 256, 512,
1024, 1769 and 2048 MiB cgroups. At 128 MiB, the largest process RSS across the three jobs
was 107.2 MiB. The largest cgroup peak was 60.0 MiB. Shared mappings can count toward RSS
while another group pays for them. These are local measurements.

The [offline sandbox job](../../sandboxes/README.md) gave the same thumbnail on Node 22.21.1,
24.22.1 and 26.15.1. An offline job does not establish that a hosted image builds or starts.

### More images and documents

All 16 [optional jobs](../../benchmark/isolates/README.md#optional-jobs) passed twice in browser
ESM on Node 26.15.1. The runner counts bytes returned on the last call, including repeated reads.
The 64 × 64 region of a 4096 × 4096 Gray16 TIFF read 14,494 of 664,517 bytes. The WebP thumbnail
read 911,176 bytes from a 649,032-byte file. Check whether the decoder can reuse the first 256 KiB.
Preparing a 768 × 512 JPEG used 66,521 of the requested 100,000 output bytes.

### Browser checks

The [live example](../../docs-astro/src/scripts/image-memory-worker.ts) shows a refusal and a retry.
The results page still uses 132 pilot rows and a separate citation comparison. Keep these distinct
from the matrix above. Chrome, Firefox and WebKit passed all 21 site cases and nine host cases
at `ea790859e`. Nine more worker cases passed at `9a978f8c2`.
The [site tests](../../browser-tests/site/runtime-memory.spec.ts) also check a local result file,
the CSV download and the static page without scripting.

### Browser memory and startup

[Six alternating Chrome 159 pairs](../../benchmark/png/resize-memory.md) resized the 2560 × 1664
wiki screenshot to width 800. Median sampled live backing storage for collection fell from
8.08 to 1.66 MB. Sampling followed forced collection at stream reads and excluded the input.
The encoded bytes matched. The change limits writes to the browser inflater for large compact
images. Process RSS showed no reliable drop. CPU results varied with load.

An independent replay compared `ea790859e` with 0.32.0 on 120 generated PNGs. It varied
color type, depth, transparency and interlacing. Full and cropped conversions gave matching
encoded results for 104 files. Both builds returned the same errors on the other 16.

The conversion bundle leaves the steps of a chain to the host that created it. In the single-file browser
experiment for `78bba5c80`, minified code fell from 4,702,754 to 4,472,301 bytes. This isolates
the import change. It is separate from the size of the integrated package.

With the same report, the [Dynamic Worker example](../../examples/cloudflare-dynamic-worker/module.ts)
can load `purejsimage/cite/pdf` for PDF input. The minified module measured 2,130,875 bytes,
compared with 5,544,632 bytes for general citation. Median import time across seven fresh Node
26.15.1 processes was 43.04 and 55.13 ms respectively. Times on this shared machine are
exploratory. [The PDF tests](../../tests/cite-pdf.test.ts) cover the narrower input contract.
The new export still needs review.

### Reading tables

The [table tests](../../tests/read-tables.test.ts) and [row questions](../../tests/collect-over-pages.test.ts)
cover single rows, headings and crops. In four generated sets, counting only answers without a
warning gives these results. A warning still needs a reader to check the answer.

| Set | Wrong before | Wrong after | Right before | Right after |
| --- | ---: | ---: | ---: | ---: |
| 360 tables, 10,280 cells | 3 | 0 | 8,291 | 8,288 |
| 60 reports, 2,859 cells | 2 | 0 | 1,389 | 1,389 |
| Same reports, `each: "row"` | 1 | 0 | 576 | 574 |
| Same reports, named row column | 11 | 0 | 614 | 611 |

The first two sets still had 4 and 380 wrong answers with warnings. The row replay started
with 577 answers without warnings, fewer than the 741 in the earlier plan. Keep the two
comparisons separate.

On page 55 of the 2024 Berkshire Hathaway annual report, 12 questions cycling through three
headings took 8,620 ms before reuse and 1,529 ms after it (5.64×). The 120 answers and crops
matched. Three distinct questions took 1,889 and 1,601 ms (1.18×). Their peak RSS rose from
243.2 to 261.5 MiB. These are medians of three warm batches on a shared machine with Node
26.15.1. The next experiment used `c7fd25aa1` as its starting point.

In a separate replay, `28fb0ce0c` reused matching names and identical strips of a picture.
The same 12 questions took 2,886 ms before and 1,408 ms after. Changing the year and limit on
12 row lists took 11,129 and 2,458 ms. Asking for 12 single cells took 1,151 and 875 ms.
All six sets of answers matched, including notes and crops. Each process ran one cold batch
and three warm batches. These are the warm medians. The earlier RSS increase did not repeat.
The starting code and machine load differed between experiments.

## Progress

P0 marks required work. P1 is the next priority. P2 and hosted measurements are optional.
At `9a978f8c2`, 63 of 132 items have evidence for the full outcome. Open items say what remains.
Test names refer to [unit tests](../../tests/), [browser cases](../../browser-tests/),
[site tests](../../browser-tests/site/) or [runner checks](../../benchmark/isolates/).
Result filenames identify local runs. The tables above summarize them.
A reference to part of an item only covers that part. A reference to its number covers all parts.

### A. Starting point

- [x] A01 (P0, no prerequisites). Identify the main commit after 0.32.0. Compare the candidate with that
      commit and account for every unrelated edit.
      Evidence from `0e665dff5` and the diff from `f3673534d` through `9a978f8c2`.
- [x] A02 (P0, needs A01). Check the dependency list, first-party implementations and browser imports. Core
      stays portable JavaScript with no runtime dependencies. Native code, WASM, threads and network access
      stay opt-in.
      Evidence from `9a978f8c2`, `package.json`, the unchanged lockfile and `npm run browser:check`.
- [x] A03a (P0, needs A01). Match npm integrity, source revision, version and exports to the 0.32.0 archive.
      Label a source build separately.
      Evidence from `9f2dcff26` and the 0.32.0 archive. SHA-256 starts with `c079d6ba2047`. All 108 export
      keys match.
- [ ] A03b (P0, needs A03a). Resolve imports from separate clean installs of both packs. Prove which code the
      Cloudflare example runs with its checkout option.
      `module.ts` checks that checkout imports avoid installed packages. Repeat the two clean installs with
      the same consumer.
- [x] A04 (P0, needs A01). Follow the roadmap link here. Check that every item has a priority, prerequisites,
      a test for completion and room for evidence.
      Evidence from `a24756c0a`, `0e665dff5` and the [roadmap](../../ROADMAP.md#current-plan).
- [x] A05a (P0, needs A01). Trace planning, limits, variants, errors, sources, sinks and command options
      through the current API, tests and guides. Record gaps.
      Evidence from `11bddba0f`, `27bb07f76`, [conversion limits](../convert.md#which-limit-applies) and the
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
      Evidence from `11bddba0f`, [the limit table](../convert.md#which-limit-applies), `bombs.test.ts` and
      `png.test.ts`.
- [x] B04 (P0, needs B03). Test the third argument in both APIs. Keep recipes, ordinary results, `variants`
      and `explainVariants` compatible.
      Evidence from `f5d305abf`, `c118e41ab`, `convert.test.ts`, `variants.test.ts` and
      `working-memory.test.ts`.
- [x] B05 (P0, needs B04). Verify all three plan statuses, reasons, destinations and buffer lists. Bound the
      metadata reads. Show partial counts only for unknown paths.
      Evidence from `c118e41ab`, `969f10209` and `working-memory.test.ts` for unknown paths, progressive
      headers and sink plans.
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
      Evidence from `c118e41ab`, `working-memory.test.ts` for coefficient planes and `variants.test.ts`.
- [x] B07c (P0, needs B07a, B07b). Test both destinations at the exact bound and one byte below. Check tiny
      and invalid limits, abort and byte equality with ordinary conversion.
      Evidence from `d2aa78aab`, `c6ca5deea`, `working-memory.test.ts` and
      [the photo replay](#the-same-photo-at-two-limits).
- [x] B08a (P0, needs B06). Count live copies, filters, rows, codec scratch, resize and output for a smaller
      PNG from non-interlaced 8-bit RGB and RGBA. Identify opaque runtime storage.
      Evidence from `a35a0848d`, `png.test.ts` and [the buffer counts](../../benchmark/png/resize-memory.md).
- [ ] B08b (P0, needs B08a). Demonstrate a bounded photo resize and exact transparent pixels and metadata on
      small controls. Test the boundary and an interlaced or unsupported case. Leave open without a usable
      bounded path.
      The PNG count is internal. `convert` still refuses a managed PNG path. Test metadata and the public
      boundary.
- [x] B09a (P0, needs B06). Check backpressure, completion and close on a real draining sink. Compare with
      collected output.
      Evidence from `c118e41ab`, `working-memory.test.ts` and `image-memory.spec.ts` for a separate reference
      resize.
- [ ] B09b (P0, needs B09a, C02a). Fail a write and cancel midway. Check partial byte counts, abort and
      cleanup of temporary output. Never report success for an incomplete stream.
      `working-memory.test.ts` and `convert.test.ts` cover abort and staged files. Verify how to recover a
      partial byte count when a caller's write throws.

### C. Errors and compatibility

- [ ] C01 (P0, needs A03b). Record the same failures across packed JS, CLI, browser and fixed tasks. Flag
      wrong results, missing reasons and unhandled rejections.
      The first pack comparison recorded 136 cases. Repeat on integrated packs, including a wrong ENVI hint
      and missing browser decompression.
- [x] C02a (P0, needs A05a). Type the optional details on `ImageError`. Check existing codes, causes, step
      errors, caller errors and cancellation identities.
      Evidence from `405305018`, `fb0bc83c7`, `0f1a1f2a7`, `command.test.ts`, `inspect-commands.test.ts` and
      `error-handling.test.ts`.
- [ ] C02b (P0, needs C02a, C01). Verify alternatives and missing APIs in text and JSON. Preserve exit codes
      and redaction.
      `405305018` and `convert.test.ts` cover JSON, exit and redaction. Check missing APIs in both formats
      after E06.
- [ ] C03a (P0, needs C02a). Check truncated and unsupported input, wrong hints, missing companions, ambiguous
      selections, empty answers and invalid dimensions. Run a good job next.
      `578fd1f65`, `bombs.test.ts` and `animation-limits.test.ts` cover limits. Repeat the full failure and
      recovery table on the integrated code.
- [ ] C03b (P0, needs B09, C02b). Interrupt range reads, abort before and during work, and fail a sink or
      limit. Check listener and handle counts, close or abort and fresh output on retry.
      `source-contract.test.ts` and `browser-runtime.test.ts` passed. Recount resources on retries after a
      partial write.
- [x] C03c (P0, needs C02b). Remove Web APIs at import and call time. Verify which operation needs each
      global.
      Evidence from `8420ace2a`, `node --experimental-vm-modules benchmark/isolates/bare.mts --omissions`.
- [ ] C04a (P0, needs B06, C02b). Compare JS, CLI JSON, browser and command recovery details. Parse stdout
      separately from diagnostics on stderr.
      `09a88dc46`, `0ead02d7a` and `convert.test.ts` cover `convert --explain` and `--max-managed-bytes`.
      Check the same details on all four surfaces.
- [x] C04b (P0, needs C04a, B07). Retry to a sink with identical output. Stop if it still fails. Require
      consent to change size, quality, color, page, range, frame, uncertainty or precision.
      Evidence from `09a88dc46`, `b22828d6a`, `27bb07f76`, `convert.test.ts` and `image-memory.spec.ts`.
- [ ] C05a (P0, needs A03b). Compare public imports, declarations, supported module systems and tree shaking
      on supported Node versions and browser builds. Check for Node globals and new polyfills.
      The early comparison covered 268 imports on Node 22, 24 and 26. Repeat with the final declarations and
      bundles.
- [ ] C05b (P0, needs C05a). Run the same conversions in both installs with offset views, blobs, range reads,
      streams, sinks and cancellation.
      Initial pack checks matched offset views, blobs, ranges and streams. Repeat with both sink failure and
      cancellation.
- [x] C06a (P0, needs A05a). Reproduce wrong columns for Power and Power limit in watts. Test a one-row table,
      changed headings, units, signed conditions and ambiguous pages.
      Evidence from `af04068b7`, `collect.test.ts`, `collect-names.test.ts`, `read-tables.test.ts` and
      `table-breaks.test.ts`.
- [x] C06b (P0, needs C06a). Check values, units, positions, notes and crops after fixes. Count both useful
      answers and silent errors on the same questions.
      Evidence from `bbc6b32d8`, `65b5356d5`, `collect-over-pages.test.ts` and
      [four replays](#reading-tables).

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
      [sample rows](../../benchmark/isolates/site.json).
- [ ] D04a (P0, needs D03). Exercise `ok`, `wrong`, `refused`, `missing-capability`, `failed`, `timeout`,
      `killed`, `skipped` and `untested`. Record explicit expectations. Unexpected rows exit 1.
      `matrix.test.mts` covers signals, refusal and missing tools. Test skipped rows and fix the
      classification of missing APIs in D10.
- [ ] D04b (P0, needs D04a). Keep completed rows after a failure, continue independent jobs and show
      incomplete rounds. Require separate evidence for an out-of-memory diagnosis.
      `ccf0e1cb3` saved all 20 rows despite 12 failures. Interrupt a round and verify the partial file and
      exit status.
- [x] D05 (P0, needs D04). Generate terminal, JSON, CSV and compact site data from the same results. Trace
      each summary to raw trials.
      Evidence from `8b3c33943`, `bb553f658`, `matrix.test.mts`, `--report` and `runtime-memory.spec.ts`.

#### Hosts

- [ ] D06 (P0, needs A03b, D17). Verify all four jobs on supported and development Node versions. Report
      installed package and browser ESM separately.
      Node 22.21.1, 24.22.1 and 26.15.1 passed both import modes. Repeat both packs on every version.
- [x] D07 (P0, needs D17). Run the same files offline in actual Deno and Bun. Record versions and check output
      through completion.
      Evidence from `2f12b1ff1`, `check.mts` and [the Deno and Bun rows](#what-ran-in-each-host).
- [x] D08 (P0, needs D17, C03c). Use [the Node context](../../benchmark/isolates/bare.mts) with minimal
      globals. Remove each in turn and verify the operation and error. Label this a compatibility test.
      Evidence from `8420ace2a`, `9853491a4`, `bare.mts --omissions` and `isolates.pw.ts`.
- [x] D09 (P0, needs D17). Verify identical answers in local workerd with direct code, embedded code and a
      fixed binding.
      Evidence from `2f12b1ff1`, `check.mts` and [15 timing rows](#what-ran-in-each-host).
- [ ] D10 (P0, needs D17). Run raw V8 with isolated-vm at 16, 32, 64 and 128 MB on JPEG. Check missing globals
      on the other jobs and retest with them.
      `9853491a4` and [the raw V8 run](#what-ran-in-each-host) cover all four sizes. Retest the missing
      services in isolated-vm itself.
- [x] D11 (P0, needs D17). Compare Chromium page and dedicated Web Worker output, transfers, abort and
      cleanup. Record version and available counters.
      Evidence from `6cde1aa5d`, `6723ab6a7`, `hosts.pw.ts`, `isolates.pw.ts` and
      [the matrix](#what-ran-in-each-host).
- [x] D12 (P1, needs D17). Verify output in Firefox and WebKit with Playwright. Keep answers visible when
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
      version and answer without adding required tools. Evidence pending.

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
      Evidence from `9853491a4`, `ccf0e1cb3`, `matrix.test.mts` and
      [all 100 timing rows](#what-ran-in-each-host).
- [x] D19a (P0, needs D09, D28). Compare citation in both designs. Measure host and guest in each and process
      RSS separately. Check the same answer and crop.
      Evidence from `8b3c33943`, `runtime-memory.spec.ts` and
      [the two citation designs](#what-ran-in-each-host).
- [ ] D19b (P0, needs D09). Show which operations cross the binding. Verify requests cannot inherit another
      user's bytes, results or identity.
      The stress run checks instance IDs and cancellation. Test cross-request isolation with distinct
      identities and inputs.
- [ ] D20a (P0, needs D25, D17). Inspect a large file without pixels. Resize the reference JPEG, a progressive
      photo and an EXIF rotation. Check convenience and narrow imports.
      `460fb0282` checks the four pictures. Repeat with the same inputs through both import choices.
- [ ] D20b (P0, needs D20a, B08). Compare collection and draining on photos and a large transparent PNG.
      Include an interlaced control and verify alpha.
      `jobs16.json` includes a drained JPEG and both PNGs. Add a draining transparent PNG and the managed
      path.
- [ ] D21a (P0, needs D25, D17). Render a scan with large images, a dense report or map and a multipage
      filing. Record page operations and bytes read.
      `57730a1d3` verifies a scan. Add the large filing and page operation counts.
- [ ] D21b (P0, needs D21a). Check extracted figures and repeated questions on one page, including an
      ambiguous answer and its crop.
      The report uses extracted text and a fixed figure box. Check ambiguous answers and their own crops.
- [ ] D22 (P0, needs D25, D17). Verify a compressed plane and a high-depth region of a large tiled file. Match
      values, preview and byte ranges. Flag full reads.
      `matrix.test.mts` checks the tiled read. Verify the preview and exact requested ranges too.
- [ ] D23a (P1, needs D25, D17). Check a WebP thumbnail and one selected animation frame with optional
      acceleration measured separately.
      Both default jobs passed in `jobs16.json`. Record the optional accelerated path separately.
- [x] D23b (P1, needs D25, D17). Compare two 4K screenshots and prepare an image for vision input. Verify
      dimensions, format and byte ceiling.
      Evidence from `460fb0282`, `jobs16.json` and [the extra jobs](#more-images-and-documents).
- [x] D24a (P0, needs D17). Run at least 50 warm calls mixing sizes, failure, cancellation and recovery. Track
      retained memory and resources. Complete 100 sequential images on one path.
      Evidence from `ccf0e1cb3`, `814abccaa`, `stress2.json` and
      [the recovery checks](#long-lived-and-limited-hosts).
- [x] D24b (P0, needs D24a). Try one, two and where useful four independent jobs. Prove overlap or
      serialization and isolate identity. Test a host limit, separate outputs and independent aborts.
      Evidence from `814abccaa`, `6dc44dbfd`, `agent-final.json` and
      [the overlap check](#long-lived-and-limited-hosts).
- [ ] D25 (P0, needs A05b). Check licenses, attribution, source, modifications, dimensions, hashes and sizes
      before using new inputs. Pin expected answers and destinations. Keep large data outside npm and initial
      loads.
      The [fixture notes](../../benchmark/isolates/README.md#optional-jobs) cover the scan and generated
      files. Verify rights for the reused site inputs and inspect the pack.

#### How to measure

- [ ] D26 (P0, needs D03). Report reservation, observed managed peak, heap plus backing storage, after-call
      memory, RSS, cgroup and provider data separately. Label configured limits.
      Samples, RSS and cgroups are separate. The measured peak of live managed buffers is still missing.
- [ ] D27a (P0, needs D26). Use fresh processes for high-water trials. Include idle and empty controls.
      Separate startup, input, first and warm compute, transfer and total time.
      `matrix.mts` separates fresh processes, the empty job and calls. Account for transfer time across hosts.
- [ ] D27b (P0, needs D27a). Report wall time, CPU where available, throughput, bytes read and written, size
      and fidelity. Test missing platform counters without losing job results.
      The extra jobs count reads and output. Check CPU and throughput coverage when host counters are absent.
- [ ] D28 (P0, needs D27a). Sample workerd before, during and after a call in a separate pass. Document missed
      short or native allocations and copies from transport, cloning, encoding and storage.
      `8b3c33943` records separate samples in `site.json`. Finish the copy accounting for transport and
      storage.
- [ ] D29a (P0, needs D27, D28). Alternate matched builds without competing load. Use at least five pairs
      where possible and more when the benchmark requires it. Show cold and warm medians, ranges, counts and
      failures.
      `bb553f658` and `matrix.test.mts` check alternating pairs. Run real matched builds.
- [ ] D29b (P0, needs D29a). Repeat significant improvements on the integrated build and disclose variation.
      Keep pilots separate.
      Repeat the PNG, table and startup experiments on the same candidate.
- [ ] D30 (P0, needs D02a, D05). Reproduce a single row, one job across hosts, local matrix, stress and site
      data from a clean install. List versions and optional tools. Test checkout and pack.
      The CLI exported 20 saved rows to CSV and site JSON. Repeat all commands from a clean install.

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
- [ ] D34a (P0, needs A03b, C04b). Stage only a pack, input and task for a new consumer. Test an 800 px
      fixed-quality request at 8 MiB, an impossible limit and an unsupported or ambiguous case. Evidence pending.
- [ ] D34b (P0, needs D34a). Score after submission. Report first attempts, retries, choice of sink or stop,
      fidelity, tools, access, time and observed cost separately from scripted checks. Evidence pending.
- [x] D35 (P0, needs A05b). Give setup, validation, expected fields and cleanup for each optional service.
      Show local results independently of live access.
      Evidence from `ba031f9c5`, `8ec5b2b37`, `a10139d11` and the [service guides](#optional-hosted-work).

### E. Where the time and memory go

- [ ] E01a (P0, needs D25). Pin inputs and outputs. Check [earlier
      experiments](../../benchmark/optimization-log.md). Profile CPU, startup, eager imports, allocations,
      live copies and repeated reads.
      The PNG and table profiles identify copies and repeated reads. Extend the profiles across the remaining
      inputs.
- [ ] E01b (P0, needs E01a). Rank costs on real jobs. Profile again after each change. Drop experiments that
      lose or only help synthetic cases.
      The [PNG experiments](../../benchmark/png/resize-memory.md) include rejected changes. Rank the remaining
      costs after integration.
- [x] E02a (P0, needs E01a, D20a). Inspect PNG resize and JPEG collection for full frames, duplicate buffers,
      retained rows and conversions. Verify exact output on small and large files.
      Evidence from `3fa83e18a`, `a35a0848d`, `3e3138a0f`, `png.test.ts`, `png-chunks.test.ts` and
      `working-memory.test.ts`.
- [ ] E02b (P1, needs E02a, D29). Reduce measured peak memory or median CPU by at least 20% on one ordinary
      web job. Check the other metric and output too.
      The browser sample fell by about 79%. Repeat with CPU and RSS on matched builds without other load.
- [x] E03a (P0, needs E01a, D21b). Bound table reuse for `each: "row"` within one job. Check one and many
      questions, same page number in different files, changed options, abort, ambiguity and memory after
      disposal.
      Evidence from `bc68b11f4`, `c7fd25aa1`, `collect-over-pages.test.ts` and
      [the batch measurements](#reading-tables).
- [ ] E03b (P1, needs E03a, D29). Halve the time for repeated questions on a real report page with the same
      answers.
      Both pilots exceeded the target on repeated questions. Repeat on matched builds under D29.
- [ ] E04a (P0, needs E01a). Trace JPEG, PDF rendering, citation, commands and conversion imports. Explain the
      size difference between page and citation. Separate transfer, code, startup and operation memory.
      `78bba5c80` identifies eager chain imports. Separate page and citation startup costs from operation
      memory.
- [ ] E04b (P0, needs E04a). Test narrower existing imports. Check fallback, single-file dynamic use and
      public exports before retaining a change.
      `98497b16c`, `26b0254db` and `cite-pdf.test.ts` check the PDF entry. Verify the final pack and fix G05b.
- [x] E05 (P0, needs D24a). Check retained input views, listeners, readers, queues, background work, Web
      Workers and blob URLs. Fix reproduced leaks. Label forced GC diagnostics separately.
      Evidence from `651490035` and `cf71f630c`. `browser-runtime.test.ts` checks one listener after reload.
      `open-files.test.ts` checks closed pages and views with forced GC for diagnosis. `image-worker.pw.ts`
      checks queues, timeout, cancellation and shutdown. Only the test creates and revokes its blob URLs.
- [ ] E06 (P0, needs C03c, D08). Try narrower imports or lazy setup for missing globals. Name any required
      service and fallback. Test that a resource error cannot start a costlier path.
      The omission checks name the missing services. Test fallback behavior and allocation failures in the
      integrated build.
- [ ] E07a (P0, needs D29, E01b). Compare integrated and published builds by fixture, operation, implementation,
      host, versions, method, units, trials, time, memory, quality and size. Include regressions.
      Evidence pending.
- [ ] E07b (P0, needs E07a). Check orientation, ICC, alpha, depth, numbers, text and crop meaning. For missed
      targets give the attempted change, bottleneck and next experiment. Evidence pending.
- [ ] E08 (P1, needs E06). Add first-party streaming inflate and deflate for hosts without compression
      streams. Check bounded storage, damaged input and cancellation. Run thumbnail, page, cite and plane in
      bare V8 without added globals and match all four pinned answers.
      The raw V8 run still fails on page, cite and plane.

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
- [ ] F05b (P0, needs F05a). Verify responsive keyboard controls, visible focus and accessible status
      messages. Check that sample and codec downloads wait for use.
      `image-memory.spec.ts` checks keyboard activation, focus and lazy loading. Verify narrow-screen
      navigation and announcements.
- [x] F06 (P0, needs D05). Show the four jobs at `/benchmarks/memory/` in static HTML. Let readers select a
      task and copy the command behind a result.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` with and without scripting.
- [x] F07 (P0, needs F06, D26). Identify input, output, date, host, version, units, method and range. Show
      host beside guest, startup beside first and warm calls. Name missing, refused, failed and untested cells
      in text. Never rank missing data.
      Evidence from `8487a4706`, `result.test.ts` and `runtime-memory.spec.ts` on the pilot data.
- [x] F08 (P0, needs F07, D19). Switch one citation between embedded code and binding. Show the answer, crop,
      file location and both samples. Distinguish recorded workerd data from work in the browser.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` for switching citation designs.
- [x] F09a (P0, needs F06). Link deterministic JSON, CSV and method. Verify the build and page load run no
      benchmarks.
      Evidence from `8487a4706`, `npm run docs:build` and `runtime-memory.spec.ts` for per-pass downloads.
- [x] F09b (P0, needs F09a). Assess local result comparison. If enabled, limit file size, validate rows,
      report invalid data, match settings, keep data local and restore defaults on reset.
      Evidence from `8487a4706` and `runtime-memory.spec.ts` for matching, size limits, invalid input and
      reset.
- [ ] F10 (P1, needs D22). Show fetched bytes versus total bytes for a tiled region in Raster X-Ray or an
      equivalent example. Check the ranges and values on a controlled source. Evidence pending.
- [ ] F11 (P0, needs F05, F07). Link from the homepage JPEG section, performance pages, tools, isolate guide
      and relevant docs. Reach each example in two clicks. Preserve existing workflows and initial load.
      `73ac1c249` links both examples from all six built pages. Check the previous workflows and initial
      loads.
- [ ] F12a (P0, needs C04b, A03b). Run ordinary, limited and faithful retry examples from the pack. Share
      conversion code across thin Node, Lambda and Worker adapters. Evidence pending.
- [ ] F12b (P0, needs F12a, E06, D30). Explain when to drain, stop, change the request with consent, reduce
      concurrency or move hosts. Give exact missing API fixes and local commands. Evidence pending.
- [ ] F13 (P0, needs F12). Check installed instructions, CLI help, documentation inputs, discovery files and
      roadmap for a short retry and stop rule. Keep older measurements labeled. Evidence pending.
- [ ] F14 (P0, needs E07, F08). Check whether an article adds measured evidence. If so, show photo and citation
      code, remaining failures and unreleased status. Otherwise record why it was omitted. Evidence pending.
- [ ] F15a (P0, needs F11, F09). Test the built site at desktop and mobile widths with sample, local, unknown,
      invalid, refused and cancelled requests. Try retry, reset, comparison, commands, keyboard, links and
      history.
      `image-memory.spec.ts` and `runtime-memory.spec.ts` passed on three engines. Check history, links and
      all states at both widths.
- [ ] F15b (P0, needs F15a). Inspect console, requests and screenshots for errors, clipping, unreadable tables
      and overflow after fixes. Save public-fixture screenshots outside npm.
      Screenshots exist at 390 and 1280 px. Repeat visual and console checks after replacing the pilot.

### G. CI and installation

- [x] G01 (P0, needs A01). Record the jobs and durations for recent scoped changes. Replay small edits and
      identify every full-run trigger without changing selection.
      Evidence from `0e665dff5`, `ci-scope.test.ts` and [the CI comparison](#what-a-small-pull-request-runs).
- [ ] G02 (P0, needs A05b). Put small deterministic tests in the nearest suites. Cover exact limits, zero
      writes, missing APIs, alpha, abort and recovery. Reuse browser coverage and check duration.
      Focused tests pass for the main paths. Check duration and new cases after the remaining fixes.
- [ ] G03 (P0, needs G01, G02). Target less than 10 s added to a comparable small PR. Keep costly runs optional.
      Check for new required jobs, services, downloads or timing thresholds. Evidence pending.
- [ ] G04 (P0, needs G03). Compare matched scopes, selected jobs, test times, last finish and runner time.
      Separate local estimates from CI. Recheck after removing avoidable overhead. Evidence pending.
- [ ] G05a (P0, needs A03b). Inspect packed files and dependency graph for duplicate data, benchmarks, unexpected
      modules and native dependencies. Evidence pending.
- [ ] G05b (P0, needs G05a, F11). Verify size ceilings, single-file app, narrow imports and first site and
      demo loads. Fix growth without increasing ceilings.
      `tools.test.ts` measured 350,059 gzip bytes for the map reader and PNG app at `9a978f8c2`. It must stay
      below 350,000.
- [ ] G06a (P0, needs G02, G05). Run focused checks and `npm run check` on the integrated tree. Check
      generated data, package, browser, site and smoke tests after fixes.
      Build and typecheck passed at `9a978f8c2`. Resolve G05b and run the integrated checks.
- [ ] G06b (P0, needs G06a). Match changed areas to required slow tests, lane types, capability checks and
      integrations. Record results and any inapplicable checks. Evidence pending.

### H. Final checks

- [ ] H01a (P0, needs G06). Verify current upstream changes are included. Run the README, examples and demos in a
      clean consumer of the local pack without workspace imports. Evidence pending.
- [ ] H01b (P0, needs H01a, E07). Identify the measured revision in every result. Rerun affected cells after
      behavior changes. Evidence pending.
- [ ] H02a (P0, needs H01). Independently test API compatibility, memory accounting, partial writes, cancellation,
      document answers and scientific values. Record reproducible findings and retest fixes. Evidence pending.
- [ ] H02b (P0, needs H01). Review measurement claims, site usability, prose, package contents and CI cost.
      Reproduce unclear claims and verify corrections. Evidence pending.
- [ ] H03 (P0, needs H02). Inspect the diff for unrelated changes, generated drift, private data, large or
      unlicensed files and release edits. Verify attribution and Unreleased notes. Evidence pending.
- [ ] H04a (P0, needs H03). Match every P0 outcome to evidence or an exact blocker. Separate missed targets,
      deferrals and unrun services. Check failed rows remain visible. Evidence pending.
- [ ] H04b (P0, needs H03). Start at the README in a clean install. Reproduce the main example and trace every
      positive claim to a result. Evidence pending.
- [ ] H05 (P0, needs H04). Prepare one integrated review with this list, results, commands, screenshots, tests, CI
      impact, dependencies, limits and hosted status. Include corpus order if needed. Record the PR link after
      submission. Evidence pending.
- [ ] H06 (P0, needs H05). Check required CI results on the final revision. Verify fixes on the same change.
      Identify prior failures or external blockers with evidence. Evidence pending.

## Optional hosted work

No hosted result for this candidate has been verified here. Local runs cannot establish provider
limits, prices or minimum viable memory. When a run is available, attach its date and revision.

| Service | Status | What to record |
| --- | --- | --- |
| [AWS Lambda](../../benchmark/aws-lambda/README.md) | Untested | D31 tiers, region, architecture, runtime, package size, init, billed duration, reuse, peak memory, errors and storage time |
| [Cloudflare Workers](../../benchmark/isolates/hosted/README.md) | Untested | D32 modes, CPU, overlap, output and provider limits |
| [Hosted sandboxes](../../sandboxes/README.md) | Untested | D14 and D33 job, image, offline setup, process use and sandbox overhead |

## Known limits

- Raw V8 runs the JPEG without added globals. The other three jobs still fail. See D10 and E08.
- A sink can retain the entire result. Bytes already sent to a caller may be impossible to retract.
- Browser and isolate samples can miss native allocations and short peaks.

## Missed goals

- G05b needs to shed at least 60 gzip bytes. Trace the imports and rerun the size test.
- E02b and E03b still need paired runs on matched builds. PNG process RSS and CPU showed no clear gain.
  Table reuse helped lists more than single cells in the second test. Repeat both on the final build.
- G03 needs comparable CI runs before the time change is known.

## Deferred work

No P1 or P2 decision yet. Give each deferred item an ID, a reason and a condition for revisiting it.
