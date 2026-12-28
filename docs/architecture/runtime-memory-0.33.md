# Will this image job fit? The plan for 0.33

## Goal

- Resize a large upload on a small server with the usual call.
- Let a caller set a limit on the buffers PureJsImage allocates.
- Show when writing to a sink saves enough space to keep the same image.
- Explain when the job cannot start and what the caller can do next.
- Let a reader repeat the measurement in a sandbox, browser or server.

This work is unreleased. It follows [Answers that can be checked](evidence.md#for-the-next-cycle).
The examples below describe the proposed API. Use the [roadmap](../../ROADMAP.md) for other work.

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
  "message": "Collecting this JPEG needs more space than the limit allows.",
  "details": {
    "stage": "plan", "limit": "maxManagedBytes", "unit": "bytes",
    "allowed": 8388608, "required": 14962420, "bytesWritten": 0,
    "alternatives": [{ "change": "sink", "sameOutput": true, "requiredBytes": 4509428 }]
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
one pass. These excerpts illustrate a completed call and an unavailable host. They show the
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
    "location": "local", "status": "untested", "expected": true,
    "reason": "isolated-vm is absent", "timing": null, "memory": null, "unavailable": {}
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
The missing step is to check the same bound in a high-level conversion and its plan.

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

## Progress

P0 marks required work. P1 is the next priority. P2 and hosted measurements are optional.
Each item names its prerequisites.
Replace “Evidence pending” with a commit, test or result link when the integrated change passes.
A reference to part of an item only covers that part. A reference to its number covers all parts.

### A. Starting point

- [ ] A01 (P0, no prerequisites). Identify the main commit after 0.32.0. Compare the candidate with that commit
      and account for every unrelated edit. Evidence pending.
- [ ] A02 (P0, needs A01). Check the dependency list, first-party implementations and browser imports. Core stays
      portable JavaScript with no runtime dependencies. Native code, WASM, threads and network access stay opt-in.
      Evidence pending.
- [ ] A03a (P0, needs A01). Match npm integrity, source revision, version and exports to the 0.32.0 archive. Label
      a source build separately. Evidence pending.
- [ ] A03b (P0, needs A03a). Resolve imports from separate clean installs of both packs. Prove which code the
      Cloudflare example runs with its checkout option. Evidence pending.
- [ ] A04 (P0, needs A01). Follow the roadmap link here. Check that every item has a priority, prerequisites, a
      test for completion and room for evidence. Evidence in the [roadmap](../../ROADMAP.md#current-plan)
      and this checklist.
- [ ] A05a (P0, needs A01). Trace planning, limits, variants, errors, sources, sinks and command options through
      the current API, tests and guides. Record gaps. Evidence pending.
- [ ] A05b (P0, needs A01). List reusable benchmarks, examples, site tools and package checks. Record the commands
      and failures on the unchanged tree. Evidence in [starting measurements](#starting-measurements).

### B. A limit for one conversion

- [ ] B01 (P0, needs A03a, A05a). Compare `convert`, `explainConvert`, `explainImage` and `encodeWithBudget` on
      Old Faithful with automatic orientation, width 800 and JPEG quality 80. Explain what a 1 MiB
      `limits.maxWorkingBytes` allows when decoder memory is unknown. Evidence pending.
- [ ] B02 (P0, needs B01). Check the example bounds above against both destinations. At 16 MiB compare all 83,318
      expected bytes. At 8 MiB check collection refusal and sink success. Explain any change. Evidence pending.
- [ ] B03 (P0, needs A05a). Map each limit to its units, default and enforcement point. Cover input, pixels,
      decoded bytes, working buffers, output, page steps and concurrent work. Check existing PNG defaults.
      Evidence pending.
- [ ] B04 (P0, needs B03). Test the third argument in both APIs. Keep recipes, ordinary results, `variants` and
      `explainVariants` compatible. Evidence pending.
- [ ] B05 (P0, needs B04). Verify all three plan statuses, reasons, destinations and buffer lists. Bound the
      metadata reads. Show partial counts only for unknown paths. Evidence pending.
- [ ] B06a (P0, needs B05, C02a). Change the input or options after planning. Execution checks again, refuses over
      or unknown with zero writes and never reduces fidelity. Evidence pending.
- [ ] B06b (P0, needs B05). Prove a one-shot conversion opens once and a plan reads no pixels. Evidence pending.
- [ ] B07a (P0, needs B06). Bound baseline JPEG resize to JPEG for collection and a draining sink. Include decode
      bands, EXIF rotation, resampling, queues, encoder and output. Evidence pending.
- [ ] B07b (P0, needs B07a). Repeat with progressive JPEG. Include retained coefficients and check earlier outputs
      against the existing variant limits. Evidence pending.
- [ ] B07c (P0, needs B07a, B07b). Test both destinations at the exact bound and one byte below. Check tiny and
      invalid limits, abort and byte equality with ordinary conversion. Evidence pending.
- [ ] B08a (P0, needs B06). Count live copies, filters, rows, codec scratch, resize and output for a smaller PNG
      from non-interlaced 8-bit RGB and RGBA. Identify opaque runtime storage. Evidence pending.
- [ ] B08b (P0, needs B08a). Demonstrate a bounded photo resize and exact transparent pixels and metadata on small
      controls. Test the boundary and an interlaced or unsupported case. Leave open without a usable bounded path.
      Evidence pending.
- [ ] B09a (P0, needs B06). Check backpressure, completion and close on a real draining sink. Compare with
      collected output. Evidence pending.
- [ ] B09b (P0, needs B09a, C02a). Fail a write and cancel midway. Check partial byte counts, abort and cleanup of
      temporary output. Never report success for an incomplete stream. Evidence pending.

### C. Errors and compatibility

- [ ] C01 (P0, needs A03b). Record the same failures across packed JS, CLI, browser and fixed tasks. Flag wrong
      results, missing reasons and unhandled rejections. Evidence pending.
- [ ] C02a (P0, needs A05a). Type the optional details on `ImageError`. Check existing codes, causes, step errors,
      caller errors and cancellation identities. Evidence pending.
- [ ] C02b (P0, needs C02a, C01). Verify alternatives and missing APIs in text and JSON. Preserve exit codes and
      redaction. Evidence pending.
- [ ] C03a (P0, needs C02a). Check truncated and unsupported input, wrong hints, missing companions, ambiguous
      selections, empty answers and invalid dimensions. Run a good job next. Evidence pending.
- [ ] C03b (P0, needs B09, C02b). Interrupt range reads, abort before and during work, and fail a sink or limit.
      Check listener and handle counts, close or abort and fresh output on retry. Evidence pending.
- [ ] C03c (P0, needs C02b). Remove Web APIs at import and call time. Verify which operation needs each global.
      Evidence pending.
- [ ] C04a (P0, needs B06, C02b). Compare JS, CLI JSON, browser and command recovery details. Parse stdout
      separately from diagnostics on stderr. Evidence pending.
- [ ] C04b (P0, needs C04a, B07). Retry to a sink with identical output. Stop if it still fails. Require consent
      to change size, quality, color, page, range, frame, uncertainty or precision. Evidence pending.
- [ ] C05a (P0, needs A03b). Compare public imports, declarations, supported module systems and tree shaking on
      supported Node versions and browser builds. Check for Node globals and new polyfills. Evidence pending.
- [ ] C05b (P0, needs C05a). Run the same conversions in both installs with offset views, blobs, range reads,
      streams, sinks and cancellation. Evidence pending.
- [ ] C06a (P0, needs A05a). Reproduce wrong columns for Power and Power limit in watts. Test a one-row table,
      changed headings, units, signed conditions and ambiguous pages. Evidence pending.
- [ ] C06b (P0, needs C06a). Check values, units, positions, notes and crops after fixes. Count both useful
      answers and silent errors on the same questions. Evidence pending.

### D. Repeat a measurement

- [ ] D01a (P0, needs A05b). Select jobs, hosts, trials, calls, output and whether to sample in one command. Reuse
      [the isolate benchmark](../../benchmark/isolates/README.md). Evidence pending.
- [ ] D01b (P0, needs D01a). Prepare inputs and modules once per build. Refuse stale hashes. Repeat a job without
      a new build. Evidence pending.
- [ ] D02a (P0, needs D01). Run smoke, paired citation, local matrix and optional stress commands. Record elapsed
      time and keep the thorough comparison available. Evidence pending.
- [ ] D02b (P1, needs D02a). Run the prepared citation pair in under 10 s. Report the observed range outside CI.
      Evidence pending.
- [ ] D03 (P0, needs D01a). Validate rows against decision 3. Include revision or package, API, destination, input
      and bundle hashes and bytes, CPU, platform, runtime and engine versions, limits, location, warmups, sample
      count, method and check digest. Evidence pending.
- [ ] D04a (P0, needs D03). Exercise `ok`, `wrong`, `refused`, `missing-capability`, `failed`, `timeout`,
      `killed`, `skipped` and `untested`. Record explicit expectations. Unexpected rows exit 1. Evidence pending.
- [ ] D04b (P0, needs D04a). Keep completed rows after a failure, continue independent jobs and show incomplete
      rounds. Require separate evidence for an out-of-memory diagnosis. Evidence pending.
- [ ] D05 (P0, needs D04). Generate terminal, JSON, CSV and compact site data from the same results. Trace each
      summary to raw trials. Evidence pending.

#### Hosts

- [ ] D06 (P0, needs A03b, D17). Verify all four jobs on supported and development Node versions. Report installed
      package and browser ESM separately. Evidence pending.
- [ ] D07 (P0, needs D17). Run the same files offline in actual Deno and Bun. Record versions and check output
      through completion. Evidence pending.
- [ ] D08 (P0, needs D17, C03c). Use [the Node context](../../benchmark/isolates/bare.mts) with minimal globals.
      Remove each in turn and verify the operation and error. Label this a compatibility test. Evidence pending.
- [ ] D09 (P0, needs D17). Verify identical answers in local workerd with direct code, embedded code and a fixed
      binding. Evidence pending.
- [ ] D10 (P0, needs D17). Run raw V8 with isolated-vm at 16, 32, 64 and 128 MB on JPEG. Check missing globals on
      the other jobs and retest with them. Blocked locally. Supply an external command and untested rows until
      run. Evidence pending.
- [ ] D11 (P0, needs D17). Compare Chromium page and dedicated Web Worker output, transfers, abort and cleanup.
      Record version and available counters. Evidence pending.
- [ ] D12 (P1, needs D17). Verify output in Firefox and WebKit with Playwright. Keep answers visible when memory
      counters are absent. Evidence pending.
- [ ] D13 (P1, needs D17, D26). Run offline Linux trials under real cgroup limits from 128 through 256, 512, 1024
      and 2048 MiB. Record CPU, swap, process and whole group. Evidence pending.
- [ ] D14 (P1, needs D33). Test available [sandbox templates](../../sandboxes/) with a local pack. Distinguish
      building a template, running a hosted job and solving a task. Evidence pending.
- [ ] D15 (P1, needs D31, D32). Run handlers locally and verify the deployment instructions against their inputs
      and outputs. List live runs separately. Evidence pending.
- [ ] D16 (P2, needs D17). Test one unresolved compatibility question on another available JS host. Record the
      version and answer without adding required tools. Evidence pending.

#### Inputs and answers

- [ ] D17a (P0, needs D01b, D03). Verify every cold, warm and sampled call and both sides of the binding against
      the four controls. Time the operation separately from verification. Evidence pending.
- [ ] D17b (P0, needs D17a). Compare deterministic bytes or independent RGBA, text and numeric answers.
      Investigate changed digests including different PNG encodings. Evidence pending.
- [ ] D18 (P0, needs D06, D07, D08, D09). Repeat the eight configurations including D10 where available with a
      load control. List failures and unavailable hosts beside successes. Use fresh timings for any comparison.
      Evidence pending.
- [ ] D19a (P0, needs D09, D28). Compare citation in both designs. Measure host and guest in each and process RSS
      separately. Check the same answer and crop. Evidence pending.
- [ ] D19b (P0, needs D09). Show which operations cross the binding. Verify requests cannot inherit another user's
      bytes, results or identity. Evidence pending.
- [ ] D20a (P0, needs D25, D17). Inspect a large file without pixels. Resize the reference JPEG, a progressive
      photo and an EXIF rotation. Check convenience and narrow imports. Evidence pending.
- [ ] D20b (P0, needs D20a, B08). Compare collection and draining on photos and a large transparent PNG. Include
      an interlaced control and verify alpha. Evidence pending.
- [ ] D21a (P0, needs D25, D17). Render a scan with large images, a dense report or map and a multipage filing.
      Record page operations and bytes read. Evidence pending.
- [ ] D21b (P0, needs D21a). Check extracted figures and repeated questions on one page, including an ambiguous
      answer and its crop. Evidence pending.
- [ ] D22 (P0, needs D25, D17). Verify a compressed plane and a high-depth region of a large tiled file. Match
      values, preview and byte ranges. Flag full reads. Evidence pending.
- [ ] D23a (P1, needs D25, D17). Check a WebP thumbnail and one selected animation frame with optional
      acceleration measured separately. Evidence pending.
- [ ] D23b (P1, needs D25, D17). Compare two 4K screenshots and prepare an image for vision input. Verify
      dimensions, format and byte ceiling. Evidence pending.
- [ ] D24a (P0, needs D17). Run at least 50 warm calls mixing sizes, failure, cancellation and recovery. Track
      retained memory and resources. Complete 100 sequential images on one path. Evidence pending.
- [ ] D24b (P0, needs D24a). Try one, two and where useful four independent jobs. Prove overlap or serialization
      and isolate identity. Test a host limit, separate outputs and independent aborts. Evidence pending.
- [ ] D25 (P0, needs A05b). Check licenses, attribution, source, modifications, dimensions, hashes and sizes
      before using new inputs. Pin expected answers and destinations. Keep large data outside npm and initial
      loads. Evidence pending.

#### How to measure

- [ ] D26 (P0, needs D03). Report reservation, observed managed peak, heap plus backing storage, after-call
      memory, RSS, cgroup and provider data separately. Label configured limits. Evidence pending.
- [ ] D27a (P0, needs D26). Use fresh processes for high-water trials. Include idle and empty controls. Separate
      startup, input, first and warm compute, transfer and total time. Evidence pending.
- [ ] D27b (P0, needs D27a). Report wall time, CPU where available, throughput, bytes read and written, size and
      fidelity. Test missing platform counters without losing job results. Evidence pending.
- [ ] D28 (P0, needs D27a). Sample workerd before, during and after a call in a separate pass. Document missed
      short or native allocations and copies from transport, cloning, encoding and storage. Evidence pending.
- [ ] D29a (P0, needs D27, D28). Alternate matched builds without competing load. Use at least five pairs where
      possible and more when the benchmark requires it. Show cold and warm medians, ranges, counts and failures.
      Evidence pending.
- [ ] D29b (P0, needs D29a). Repeat significant improvements on the integrated build and disclose variation. Keep
      pilots separate. Evidence pending.
- [ ] D30 (P0, needs D02a, D05). Reproduce a single row, one job across hosts, local matrix, stress and site data
      from a clean install. List versions and optional tools. Test checkout and pack. Evidence pending.

#### Local checks for deployment and use

- [ ] D31a (P0, needs A03b, D17). Test the packed Lambda handler locally on a JPEG thumbnail, PNG resize and PDF
      page. Time storage, compute and verification separately. Evidence pending.
- [ ] D31b (P0, needs D31a). Specify 128 MB for a narrow job, 256, 512 and 1024 MB, optional 1769 MB and one
      matched arm64 and x86_64 pair. Distinguish smallest successful tier and lowest measured cost.
      Evidence pending.
- [ ] D32 (P0, needs D09, D24b). Provide a reproducible hosted check for direct and dynamic Workers and a binding.
      Include CPU and overlap. Verify provider limits before citing them. Evidence pending.
- [ ] D33 (P0, needs A03b, D17). Stage an offline example with the existing installer. Verify output without
      network access. Give E2B and Vercel recipes using the same job IDs and separate sandbox overhead.
      Evidence pending.
- [ ] D34a (P0, needs A03b, C04b). Stage only a pack, input and task for a new consumer. Test an 800 px
      fixed-quality request at 8 MiB, an impossible limit and an unsupported or ambiguous case. Evidence pending.
- [ ] D34b (P0, needs D34a). Score after submission. Report first attempts, retries, choice of sink or stop,
      fidelity, tools, access, time and observed cost separately from scripted checks. Evidence pending.
- [ ] D35 (P0, needs A05b). Give setup, validation, expected fields and cleanup for each optional service. Show
      local results independently of live access. Evidence pending.

### E. Where the time and memory go

- [ ] E01a (P0, needs D25). Pin inputs and outputs. Check [earlier
      experiments](../../benchmark/optimization-log.md). Profile CPU, startup, eager imports, allocations, live
      copies and repeated reads. Evidence pending.
- [ ] E01b (P0, needs E01a). Rank costs on real jobs. Profile again after each change. Drop experiments that lose
      or only help synthetic cases. Evidence pending.
- [ ] E02a (P0, needs E01a, D20a). Inspect PNG resize and JPEG collection for full frames, duplicate buffers,
      retained rows and conversions. Verify exact output on small and large files. Evidence pending.
- [ ] E02b (P1, needs E02a, D29). Reduce measured peak memory or median CPU by at least 20% on one ordinary web
      job. Check the other metric and output too. Evidence pending.
- [ ] E03a (P0, needs E01a, D21b). Bound table reuse for `each: "row"` within one job. Check one and many
      questions, same page number in different files, changed options, abort, ambiguity and memory after disposal.
      Evidence pending.
- [ ] E03b (P1, needs E03a, D29). Halve the time for repeated questions on a real report page with the same
      answers. Evidence pending.
- [ ] E04a (P0, needs E01a). Trace JPEG, PDF rendering, citation, commands and conversion imports. Explain the
      size difference between page and citation. Separate transfer, code, startup and operation memory.
      Evidence pending.
- [ ] E04b (P0, needs E04a). Test narrower existing imports. Check fallback, single-file dynamic use and public
      exports before retaining a change. Evidence pending.
- [ ] E05 (P0, needs D24a). Check retained input views, listeners, readers, queues, background work, Web Workers
      and blob URLs. Fix reproduced leaks. Label forced GC diagnostics separately. Evidence pending.
- [ ] E06 (P0, needs C03c, D08). Try narrower imports or lazy setup for missing globals. Name any required service
      and fallback. Test that a resource error cannot start a costlier path. Evidence pending.
- [ ] E07a (P0, needs D29, E01b). Compare integrated and published builds by fixture, operation, implementation,
      host, versions, method, units, trials, time, memory, quality and size. Include regressions.
      Evidence pending.
- [ ] E07b (P0, needs E07a). Check orientation, ICC, alpha, depth, numbers, text and crop meaning. For missed
      targets give the attempted change, bottleneck and next experiment. Evidence pending.

### F. Try the job in a browser

- [ ] F01 (P0, needs B05). Keep the fast formula at `/tools/image-memory-calculator/`. Add a live operation on the
      local build. Label estimates, reservations and measured RSS separately. Evidence pending.
- [ ] F02a (P0, needs F01, D25). Offer Old Faithful at 800 px, 8 and 16 MiB presets and a custom limit. Show both
      destinations, largest buffers and copyable code for the settings. Evidence pending.
- [ ] F02b (P0, needs F02a). Try a local file without uploading it. Compare a supported progressive photo or
      transparent PNG. Evidence pending.
- [ ] F03a (P0, needs F02a, C04b). Show the actual refusal and sink retry at 8 MiB. If the bounds move, derive a
      limit between them. Show what to do when neither fits. Evidence pending.
- [ ] F03b (P0, needs F03a, F04). Check output dimensions, byte count, preview and equality with a separately
      requested higher-limit reference. Evidence pending.
- [ ] F04 (P0, needs B09, F01). Drain and count or hash chunks as they arrive. Disclose storage for preview,
      download, comparison and browser buffers. Keep reference work outside the limited run. Evidence pending.
- [ ] F05a (P0, needs F02). Test lazy loading, local input validation, progress, cancel, retry, reset and
      disposal. Rapid requests must show only the latest result. Evidence pending.
- [ ] F05b (P0, needs F05a). Verify responsive keyboard controls, visible focus and accessible status messages.
      Check that sample and codec downloads wait for use. Evidence pending.
- [ ] F06 (P0, needs D05). Show the four jobs at `/benchmarks/memory/` in static HTML. Let readers select a task
      and copy the command behind a result. Evidence pending.
- [ ] F07 (P0, needs F06, D26). Identify input, output, date, host, version, units, method and range. Show host
      beside guest, startup beside first and warm calls. Name missing, refused, failed and untested cells in text.
      Never rank missing data. Evidence pending.
- [ ] F08 (P0, needs F07, D19). Switch one citation between embedded code and binding. Show the answer, crop, file
      location and both samples. Distinguish recorded workerd data from work in the browser. Evidence pending.
- [ ] F09a (P0, needs F06). Link deterministic JSON, CSV and method. Verify the build and page load run no
      benchmarks. Evidence pending.
- [ ] F09b (P0, needs F09a). Assess local result comparison. If enabled, limit file size, validate rows, report
      invalid data, match settings, keep data local and restore defaults on reset. Evidence pending.
- [ ] F10 (P1, needs D22). Show fetched bytes versus total bytes for a tiled region in Raster X-Ray or an
      equivalent example. Check the ranges and values on a controlled source. Evidence pending.
- [ ] F11 (P0, needs F05, F07). Link from the homepage JPEG section, performance pages, tools, isolate guide and
      relevant docs. Reach each example in two clicks. Preserve existing workflows and initial load.
      Evidence pending.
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
      history. Evidence pending.
- [ ] F15b (P0, needs F15a). Inspect console, requests and screenshots for errors, clipping, unreadable tables and
      overflow after fixes. Save public-fixture screenshots outside npm. Evidence pending.

### G. CI and installation

- [ ] G01 (P0, needs A01). Record the jobs and durations for recent scoped changes. Replay small edits and
      identify every full-run trigger without changing selection.
      Evidence in [the CI comparison](#what-a-small-pull-request-runs).
- [ ] G02 (P0, needs A05b). Put small deterministic tests in the nearest suites. Cover exact limits, zero writes,
      missing APIs, alpha, abort and recovery. Reuse browser coverage and check duration. Evidence pending.
- [ ] G03 (P0, needs G01, G02). Target less than 10 s added to a comparable small PR. Keep costly runs optional.
      Check for new required jobs, services, downloads or timing thresholds. Evidence pending.
- [ ] G04 (P0, needs G03). Compare matched scopes, selected jobs, test times, last finish and runner time.
      Separate local estimates from CI. Recheck after removing avoidable overhead. Evidence pending.
- [ ] G05a (P0, needs A03b). Inspect packed files and dependency graph for duplicate data, benchmarks, unexpected
      modules and native dependencies. Evidence pending.
- [ ] G05b (P0, needs G05a, F11). Verify size ceilings, single-file app, narrow imports and first site and demo
      loads. Fix growth without increasing ceilings. Evidence pending.
- [ ] G06a (P0, needs G02, G05). Run focused checks and `npm run check` on the integrated tree. Check generated
      data, package, browser, site and smoke tests after fixes. Evidence pending.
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
| AWS Lambda | Untested | D31 tiers, region, architecture, runtime, package size, init, billed duration, reuse, peak memory, errors and storage time |
| Cloudflare Workers | Untested | D32 modes, CPU, overlap, output and provider limits |
| Hosted sandboxes | Untested | D14 and D33 job, image, offline setup, process use and sandbox overhead |

## Known limits

- Raw V8 testing is blocked here because `isolated-vm` is unavailable. The Node VM can check globals only.
- A sink can retain the entire result. Bytes already sent to a caller may be impossible to retract.
- Browser and isolate samples can miss native allocations and short peaks.

## Missed goals

No paired candidate measurements yet. Record misses for D02b, E02b, E03b and G03 with the
measured result, the limiting cost and the next test.

## Deferred work

No P1 or P2 decision yet. Give each deferred item an ID, a reason and a condition for revisiting it.
