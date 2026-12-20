# Scientific measurement workbench

Track the unreleased examples for [the library](https://github.com/PureJsImage/PureJsImage/pull/106)
and [the merged corpus changes](https://github.com/PureJsImage/PureJsImage-corpus/pull/3).
The [engineering record](verified-scientific-measurements.md) covers the earlier implementation.
The published 0.27.0 documentation remains separate. These examples use the development build.
Checks apply only to the profiles and inputs named here. The [registration and patch checklist](registered-scientific-measurements.md) tracks the next set of changes.

## Tested revisions

The [companion workflow](https://github.com/PureJsImage/PureJsImage-corpus/blob/94ec36a2838821f6ad795ef6e1c7b572990fca45/.github/workflows/measurements.yml) at `94ec36a` checks [library `4f75bb68`](https://github.com/PureJsImage/PureJsImage/commit/4f75bb68f216b7e728dcd71269fc5f3e9a863c26). The results below describe that pair.

| Local check | Result |
| --- | --- |
| `npm run check:full` and `npm run typecheck:lanes` | 7,820 fast and 229 slow tests passed. Three opt-in tests were off. Both benchmark lanes passed. |
| `npm run test:measurement-site` | 72 passed. Python independently matched the Raman samples, values and masks and all 36 Leica samples from each engine. |
| Packed browser imports | 33 package and measurement checks passed. All 243 browser exports resolved to 870 modules with no CLI or Node imports. A separate Vite app loaded 468 modules without Node shims. The browser TypeScript check passed with no Node types. |
| WebKit compatibility | 395 and 394 passed across two shards. Six tests were skipped. The resize test passed 40 consecutive runs with 60 comparisons each. |
| [Installed command](measurement-cli.md) | The same tarball passed the offline guide on Node 22.21.1, 24.22.1 and 26.15.0. [Earlier artifacts](../tests/fixtures/measurement-v1/README.md) passed all 15 applicable checks using an isolated 0.28.0 verifier. |
| [Corpus runbook](https://github.com/PureJsImage/PureJsImage-corpus/blob/94ec36a2838821f6ad795ef6e1c7b572990fca45/docs/measurement-checks.md) | 95 TypeScript, 49 Python and three companion tests passed. Both implementations passed 8/8 offline cases and 29/29 full cases with cached inputs. |

[Measured costs](measurement-costs.md#reproduce-the-range-measurements), [54 fresh trials](measurement-agent-trials.md) and the [verification notes](#evidence) include the limits and unsuccessful attempts.

[Corpus CI](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50534240933) passed, including the existing 0.17 comparison. The [hosted companion job](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50534240922/job/155927385500) reported the same compiled tree as the local run, both 8/8 comparisons, all 72 site tests and independent checks of exports from all three engines. It skipped the full sync step by design.

## Review and site structure

- [x] **R1** Confirm the open branches, heads, worktrees, reviews and checks before editing. Repeat before pushing in Q3.
- [x] **R2** Reconcile both repository rules, [architecture](architecture/application-platform.md), [job](measurement-jobs.md) and [stack](ome-zarr-stack.md) guides, [identity](contracts/reproducibility.md), [project](contracts/analysis-project-v1.md) and corpus oracle contracts.
- [x] **R3** Preserve earlier records and maintain this checklist and its supporting evidence.
- [x] **R4** Separate the CodeQL analysis job from its result. Address both file checks, compare the baseline configuration and verify the new result.
- [x] **R5** Review scoped changes and compare portable imports and sizes with the reviewed head. Keep ordinary paths and runtime dependencies unchanged.
- [x] **W1** Build the baseline site and inspect existing tools, navigation, search, mobile layouts and examples.
- [x] **W2** Link the new workflows from the homepage, related formats, guides, API and READMEs. Reach a demo within two clicks.
- [x] **W3** Publish distinct guides for measurements, windows, Raman, EDS, HDF5, stack conversion, verification, CLI, benchmarks and corpus. Test examples and expected values.
- [x] **W4** Reconcile the read-only OME-Zarr viewer with the narrower writer. Regenerate capability surfaces and date historical corpus results.
- [x] **W5** Verify HTML, Markdown, headings, search, indexes, sitemap, downloads and unreleased labels without changing published examples.
- [x] **W6** Ship only deterministic samples with hashes, provenance and rights. Build offline without a corpus checkout.

## Live examples

The examples use W1 and W6. Saved results also depend on P1–P4. Cross-runtime checks use T3.

- [x] **A1** Open an attributed map in a worker. Retain the small exact WDF control and support local files.
- [x] **A2** Link a scaled map, selected and comparison spectra, calibrated axes and a rectangular selection.
- [x] **A3** Drag or type four inclusive windows. Check counts, corrections, masks, switching products, reversed and irregular axes.
- [x] **A4** Coalesce input, cancel stale work and measure bounded previews separately from verified runs.
- [x] **A5** Recover from invalid inputs, keep raw access, download the request, plan, arrays, PNG and bundle and open it in the verifier.
- [x] **A6** Exercise both scan orders, borders, edits, missing calibration, nonfinite data and overlapping windows. Check the tiny 30 / 10 control and independent map positions.
- [x] **B1** Show the real Leica Scan dataset and accept compatible local stacks with selectable channels and depth.
- [x] **B2** Display preflight field decisions, strict refusal, explicit report consent, chunks, padding and budgets.
- [x] **B3** Track identify, write and verify. Pause after a real chunk, resume, cancel and cap memory.
- [x] **B4** Export all files by archive or supported folder. Reopen and compare with the library and Python.
- [x] **B5** Check six chunks, reversed physical Z, three channels, edges and conflicts with changed inputs or plans.
- [x] **D1** Open a direct result, a ZIP or a CLI directory and offer embedded, reference and changed examples.
- [x] **D2** Explain arrays, ROI, units, costs, versions and manifest. Track integrity, subset and original status independently.
- [x] **D3** Show discrepancy details and run a NumPy-only check. Cover lost masks and changed source or calibration.
- [x] **D4** Replay browser downloads in the installed CLI and import CLI and other browsers' files, with and without samples.
- [x] **V1** Verify legible plots, keyboard and touch controls, focus and error handling on narrow and wide screens.
- [x] **V2** Check loading, local file privacy, network isolation, cancellation and cleanup on replacement.
- [x] **V3** Drive the built pages in Chromium, Firefox and WebKit. Assert visible results, downloads and recovery.
- [x] **V4** Inspect loaded, edited, error and dark views at 1440, 1024 and 390 CSS pixels. Correct visual defects.

## Files, distribution and comparisons

- [x] **P1** Freeze the original six WDF, BCF and NDVI bundles with source, rights and test evidence before changes.
- [x] **P2** Reproduce a package-version-only incompatibility in isolation.
- [x] **P3** Record truthful reproducible producer and verifier builds independently of artifact and operation versions.
- [x] **P4** Check the compatibility matrix, structure, selection, identity and pinned replay in TypeScript and Python.
- [x] **T1** Pack the executable with a shebang and executable permissions. Keep checkout commands working.
- [x] **T2** Test help, examples, structured results, diagnostics, budgets, exit codes, cancellation and explicit reader selection.
- [x] **T3** Run the guide from a clean install with spaces on Node 22, 24 and 26. Verify all modes and refusals.
- [x] **C1** Require the eight offline cases, Python regressions and three sibling-corpus tests. Retain the published 0.17 comparison.
- [x] **C2** Pin one tested companion revision after the library push and check actual browser exports with read-only jobs.
- [x] **C3** Prepare manual and weekly checks of 29 inputs. Validate locally and separate missing inputs from incorrect results.
- [x] **C4** Confirm the dated 701 and 713 comparisons, 57 distinct regions and five optical windows across 21 datasets.
- [x] **L1** Separate source reads, identity, execution, memory, output and unknown transport in code and examples.
- [x] **L2** Retain full verification by default. Label and constrain cheaper, unverified previews with no archival claim.
- [x] **L3** Compare repeated range selections. Exercise changes, cancellation, companions and cache invalidation.
- [x] **E1** Following the three demos and P4, test a calibrated spectral reader with real and unitless controls, CLI and independent replay.
- [x] **E2** Stage isolated, fresh first attempts with identical tools and deadlines. Keep scoring outside participant directories.
- [x] **E3** Compare reviewed and revised builds and a tool-neutral control on six tasks. Record counts, refusals, accuracy, time, interventions and available usage.

## Final verification

- [x] **Q1** Run both repository gates, scientific benchmarks, packed checks, development examples and the three browser engines.
- [x] **Q2** Review both diffs and walk through the public site, local inputs, refusals, recovery, terminal replay and independent stack reopening.
- [x] **Q3** Recheck remote heads, update only the existing branches and preserve both PR descriptions and review context.
- [x] **Q4** Inspect the actual new checks, resolve actionable failures and distinguish scheduled from executed work.
- [x] **Q5** Supply revisions, previews, screenshots, runnable instructions, measured results and limits.

## Screenshots from the local build

Run `npm run build`, `npm run docs:build` and `npm run docs:preview`.
Use the preview address printed by Astro. These captures show the
development build. Timings vary by device.

<details>
<summary>Raman map, corrected peaks and the selected wood spectrum</summary>

Open `/scientific/raman/`. Pixel (16, 21) gives a ratio of 1.371996.
The plot uses a cropped and averaged [wood sample by Sultan et al.](https://doi.org/10.5281/zenodo.20675391)
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
See the [full credit and processing steps](measurement-raman.md#sample-credit).

![Raman workbench with the selected pixel, four intervals and the corrected ratio](measurements/raman-map.png)

</details>

<details>
<summary>Leica conversion after pausing and resuming</summary>

Open `/scientific/ome-zarr-writing/`. Choose report mode, channel C and
the second source plane. Pause after one chunk and resume. Check the
plane at −2 µm and all 36 samples.

![Channel C at minus two micrometres with six chunks checked and the ZIP ready](measurements/leica-conversion.png)

</details>

<details>
<summary>Raman result checked against embedded samples and the original</summary>

Open `/scientific/reproducibility/`. Choose **Replay subset** and
**Use example WDF** to check all three modes.

![Three successful checks and the raw counts for the first pixel](measurements/verified-bundle.png)

</details>

## Evidence

### Check a change to the demos

After `npm run build` and `npm run docs:build`, run
`npm run test:measurement-site -- --project=chromium --grep @smoke`.
This uses the built pages and local samples. It checks Raman selection and replay,
EDS recovery after a refused input, a resumed six-chunk export and a saved pixel.
The development suite also fits a reflected pair and reopens a detector
measurement of the predicted particle.
The main workflow reuses the Node 26 site build. The companion workflow runs the
full suite in three engines with independent numerical checks.

### Package and replay

- The [six historical jobs](../tests/fixtures/measurement-v1/README.md) exposed a
  verifier that rejected an earlier producer after a package version change.
  Integrity and replay now report both builds and check operation and provider versions.
- Compared with `7568de05`, the optional measurement entry grew by 37,204 minified
  bytes to 477,562. The core stayed at 28,830. The
  [package checks](../scripts/check-package-types.ts) install one local tarball
  for the offline CLI guide and the TypeScript and browser consumers.
  The browser check follows every portable export with tree shaking off.
- We repeated `node benchmark/scientific/run-measurement-costs.ts 5` on four regions of the same 33,690,284-byte range source. Median opening plus selection time was 65.23 ms for the unverified preview and 2,909.56 ms for full checks. The preview made 14 requests, transferred 3,407,873 bytes and read 595,148 logical bytes. Full checking made 1,053 requests, transferred 274,765,153 bytes and read 270,660,956 logical bytes. Median peak RSS was 119.23 and 175.41 MiB respectively. The preview cannot save a verified bundle.

### Browser regressions

WebKit exposed duplicate worker listeners after lazy imports in the alpha,
astronomy and scientific tools. Each worker entry now owns one listener and
loads its session separately. The regression cases reuse the worker for more
than one command.

The optional WASM resize test stalled twice in eight runs. Reusing the box and
filter workspaces across output sizes fixed the stalls. The accelerator retains
up to 4 MiB of idle linear memory. This excludes active jobs and browser overhead.
A packed app matched 12,000 JavaScript results. The CLI and default JavaScript
path do not load the accelerator.

Five paired Node 26.15.0 runs compared packed installs with `578ded9b`. In each process we ran one warmup batch and five timed batches on generated RGBA pixels. These are medians of the five process medians, including output hashing. The small batch repeated widths 1, 3 and 11 sixty times. The larger batch used widths 320, 800 and 1,200 once each.

| Input and batch size | Variant | Time before / after | Peak process RSS before / after |
| --- | --- | ---: | ---: |
| 4 × 3, 180 outputs | Scalar | 27.06 / 10.71 ms | 97.95 / 89.96 MiB |
| 4 × 3, 180 outputs | SIMD | 26.56 / 10.54 ms | 99.24 / 90.03 MiB |
| 1,600 × 1,200, three outputs | Scalar | 115.97 / 114.49 ms | 168.30 / 150.19 MiB |
| 1,600 × 1,200, three outputs | SIMD | 102.34 / 100.27 ms | 168.99 / 144.59 MiB |

All output hashes matched. The larger batch still copied 30,547,200 bytes of rows and 257,512 bytes of coefficients across the WASM boundary. Its largest linear memory stayed at 512 KiB. Median cold read, compile and instantiation time for the module was 0.74 / 0.65 ms for scalar and 0.69 / 0.70 ms for SIMD. The tarball grew by 358 bytes compressed and 1,593 bytes unpacked. Only explicit resize imports can fetch the changed WASM files. The measurement build ID and default browser bytes stayed the same.
