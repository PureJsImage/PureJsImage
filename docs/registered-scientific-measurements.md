# Registered scientific measurements

Milestones 7 to 9 shipped in 0.28.0. The [roadmap](../ROADMAP.md#scientific-and-geographic-files) tracks the remaining DE5 reader.

Measure native detector counts under a microscope region and put patch predictions
back in acquisition coordinates. A result needs a directed relationship with evidence.
Shared dimensions, names and pixel sizes alone cannot establish alignment.

Next, [inspect, preview and scan](inspect-preview-scan.md) covers unknown files,
native selections and collections.

## Status and scope

**75 of 76 items complete.** PureJsImage 0.28.0 includes the
[registered measurement API and CLI](https://purejsimage.com/scientific/registered/).
Install with `npm install --save-exact purejsimage@0.28.0`.
See the [hosted checks](#hosted-checks) and [local commands](#local-handoff).
Only [DE5](#still-open) remains open. The next step needs an unconverted
camera file with independently known scan order and detector values.

Start with [the linked example](#browser-cli-and-independent-replay).
Four native detector pixels give 704 and 44 counts. The same job runs in
the browser, the installed CLI and [LabViewer](#local-labviewer-check).
For a real acquisition, see [the Allende measurements](#allende-69-g)
and the limits of a manual fit.

See the
[previous milestone](verified-scientific-measurements.md) and
[platform decisions](architecture/application-platform.md#registered-scientific-measurements).
All three pull requests used `codex/registered-scientific-measurements`.

| Pull request | Base on main |
| --- | --- |
| [PureJsImage #107](https://github.com/PureJsImage/PureJsImage/pull/107) | `53ba0f49f6cc153d78477c196a446dfe98144dc5` |
| [PureJsImage-corpus #4](https://github.com/PureJsImage/PureJsImage-corpus/pull/4) | `4642ec24e0654950c83b9ab4327a7ce5c328d76f` |
| [PureJsImage-LabViewer #1](https://github.com/PureJsImage/PureJsImage-LabViewer/pull/1) | `b3401833007d4882b525c0421fe5db944bc410ed` |

## GSF coordinates and independent checks

The [GSF specification](https://gwyddion.net/documentation/user-guide-en/gsf.html)
requires unprefixed units. An omitted extent is 1. An omitted offset is 0.
Missing units stay unknown. The [Gwyddion 2.67 source](https://gwyddion.net/download/2.67/)
copies the offsets unchanged in `modules/file/gsffile.c` lines 174 to 187.
The [pixel conversion functions](https://gwyddion.net/documentation/libgwyprocess/GwyDataField.php#gwy-data-field-jtor)
use continuous coordinates. In `modules/file/xyzexport.c` lines 304 to 315
the exporter adds half a step. For column j the center is
`XOffset + (j + 0.5) × XReal / XRes`. Rows follow the same rule.

We loaded the three corrected controls and the small 3 × 2 corpus surface
with Gwyddion 2.67 and [snpl](https://github.com/shntrnkgw/snpl/blob/c4678df6deed6d89fd16ae17f5719a01b6fea8df/src/snpl/afm.py#L129-L139).
All 246 values matched the independent Python reference. The largest
coordinate difference was below 3.4 × 10⁻²¹ m. The Python reader starts
from decimal header values. The TypeScript GSF reader preserves the raw
header fields and reports the first center as the axis origin with
`gsf-pixel-center-v2` evidence. Other formats keep their own origin rules.

A and C start at a field edge of (0.5, 0.5) µm. The first sample center
is (1, 1) µm. B shifts both X positions by 1 µm. The headers and physical
requests use meters. The standard A rectangle spans [2.5, 6.5) µm on each
axis. In image pixel coordinates this is the original [2, 6) square.

| Independent calculation | Result |
| --- | --- |
| A, [2, 5.25) × [2, 6) µm | Detector centers have X = 9.5 − 2i and Y = 1.5 + 2j in µm. Index 8 gives (131, 9) and index 13 gives (231, 14). Totals are **362 and 23**. The old interpretation incorrectly included column 2. |
| A, quarter turn | Index 11 lies at (5.5, 5.5) µm on the segment from (7, 5) to (1, 7) µm. The closed polygon gives 1,741 and 109. The separate pixel-coordinate exercise gives 2,053 and 127. |
| Swapped axes with −1.5 and 0.5 µm steps | X = 101 − 3j, Y = −4.75 + i. The range [92, 98) × [−3.75, −2.25) includes indices 11, 12, 16, 17 on a five-column detector. Sums are 1,064 and 60. |
| Anisotropic pyramid | An 8 × 6 field reduced to 4 × 2 retains its outer edges. With 0.5 µm base pixels, level one starts at (0.25, 0.5) µm. Adding calibration leaves the bilinear samples unchanged. |
| Fractional patches | An internal seam has one owner after a round trip through base coordinates. The adjacent representable point retains its side. A 1 µm grid on A has 80 valid cells and no extra column. |

The detector checks membership against the original half-open rectangle.
Normalizing the projected image boundaries prevents a blank mask row or
a false clipping report. A full-field request selects all 20 centers. A
request starting 0.0001 µm outside the image still reports clipping.
A closed physical polygon allows for round-off in the cross product.
Calibration comparisons in the corpus use one billionth of the reference
step, so a half-step error on a nanometer grid fails.

An earlier A job still passes integrity and embedded subset replay with
its recorded axes. Original replay on those same files stops with
`Image identity, plane or calibration differs`. Corrected A has a new
digest and pair ID. Inspect the files and make a new plan. Replacing the
IPR, SPC or image also invalidates the original alignment.

The public example stays generated. We could not verify redistribution
permission for the eight Bruker files or the two RosettaSciIO EDAX maps.
The [Illinois collection](https://publish.illinois.edu/allendedata/sem-data/)
provides the 1.23 GB Allende originals for download and local analysis.
We found no explicit permission to host a crop. The [Kindisch sample](https://rodare.hzdr.de/record/4896)
has a CC BY 4.0 license and sparse observations, without a matching dense
detector map. Use the [local Allende example](measurement-edax.md#repeat-on-the-allende-meteorite)
for a real sample with manual alignment and three held-out checks.

## Hosted checks

All 35 selected [PureJsImage jobs](https://github.com/PureJsImage/PureJsImage/actions/runs/50636038491)
passed on [`87484ecb`](https://github.com/PureJsImage/PureJsImage/commit/87484ecbb94283c62320bfefcd0ae1347201e626).
The [Node 26 job](https://github.com/PureJsImage/PureJsImage/actions/runs/50636038491/job/156245476151)
ran all five Chrome smoke tests in 12.3 seconds. The focused subset
and Pages deployment were skipped. CodeQL analysis passed. The
[separate comparison](https://github.com/PureJsImage/PureJsImage/runs/156247723256)
was neutral with zero annotations. GitHub expected the older
`codeql.yml:analyze` configuration from main. The current workflow runs
`ci.yml:analyze`.

On corpus [`202f5215`](https://github.com/PureJsImage/PureJsImage-corpus/commit/202f52153736d66088e4c055d8fce5df7abc45a7),
the [repository and 0.17 checks](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50636682849)
and the [measurement comparison](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50636682824/job/156247384972)
passed. Both readers matched all eight controls. All 63 Python tests,
four evaluation tests and 93 site tests passed. The runner verified
the Raman and Leica exports from Chromium, Firefox and WebKit.
The [workflow](https://github.com/PureJsImage/PureJsImage-corpus/blob/202f52153736d66088e4c055d8fce5df7abc45a7/.github/workflows/measurements.yml)
pins the tested implementation above. The compiled SHA-256 matched the
local build. Later edits to this checklist keep that pin. The larger
registered comparisons remain opt-in.

All six [LabViewer GitHub jobs](https://github.com/PureJsImage/PureJsImage-LabViewer/actions/runs/50636741966)
passed on [`5428296c`](https://github.com/PureJsImage/PureJsImage-LabViewer/commit/5428296c0f515e517c26489a9cb0e713304ec051),
including [Firefox](https://github.com/PureJsImage/PureJsImage-LabViewer/actions/runs/50636741966/job/156247566708).
All 80 Firefox Science tests passed. `nci.hhv6-em` took 4.0 seconds on
its first attempt. An [earlier run](https://github.com/PureJsImage/PureJsImage-LabViewer/actions/runs/50630679905/job/156228518123)
had exposed a cancellation race while loading the first tile.
See the [local reproduction](#local-labviewer-check). The [WebKit run](https://github.com/PureJsImage/PureJsImage-LabViewer/actions/runs/50636741966/job/156247566733)
needed one retry for the Zarr folder picker. That test passed three times
locally with retries off and the original timeout.

## Local handoff

| Checkout and revision | Reproduce | Result |
| --- | --- | --- |
| PureJsImage · `87484ecbb94283c62320bfefcd0ae1347201e626` | `npm run check:full` and `npm run typecheck:lanes` | 7,880 fast tests and 229 slow tests passed. Three optional checks were skipped. Both benchmark lanes, browser imports, 116 docs examples, size limits and the measurement build identity passed. |
| Browser compatibility | `npm run browser:test:full -- browser-tests/scientific.pw.ts browser-tests/wsi.pw.ts browser-tests/scientific-instruments.pw.ts --workers=3 --retries=0` | All 171 passed in Chromium, Firefox and WebKit. The earlier complete run on `13226d4a` passed 2,735 with 18 skipped and no retries. |
| Site and consumers | `npm run build`, `npm run docs:build`, `npm run test:measurement-site`, `npm pack --ignore-scripts --json` | 233 pages. All 93 site tests passed. Ten files matched across the installed CLI, all three browsers and LabViewer. See [commands and screenshots](#browser-cli-and-independent-replay). |
| PureJsImage-corpus · `202f52153736d66088e4c055d8fce5df7abc45a7` | `npm run check` and `npm run check:measurements -- --library ../PureJsImage` | 99 tests and the index check passed on Node 22 and 26. Both readers passed 8 and 29 existing cases and 3 and 16 registered cases. All 15 full CLI experiments, 63 Python tests and four evaluation tests passed. |
| Corpus coverage | `npm run report:purejsimage -- --library ../PureJsImage --offline --jobs 2 --output .cache/all` and `.cache/oracles/bin/python -B oracles/regions.py` | 729 of 730 passed. The existing GSC case remains unsupported. All 730 outcomes and 362 output hashes matched `13226d4a`. Independent replay covered 453 scientific and 125 geospatial measurements. |
| PureJsImage-LabViewer · `5428296c0f515e517c26489a9cb0e713304ec051` | `corepack pnpm check:base`, `corepack pnpm test:e2e:quick` and `corepack pnpm test:science:local -- ../PureJsImage` | 649 passed, three skipped and 26 browser checks passed on published dependencies. The packed build passed four Chrome tests and 30 type checks. [Start Science](#local-labviewer-check). |

Run the measurement comparison on its own, with `--full`, with
`--registered` and with both flags. Full runs use cached originals.
We used `--revision 87484ecbb94283c62320bfefcd0ae1347201e626` with a clean
library checkout at that commit. Omit the flag on a later checkout.

The compiled library SHA-256 was
`c737ac3c0e9a1116be0a967426a641cc072b634d0c64a7c367e131072607ba0d`.
The measurement source fingerprint was
`purejsimage-measurements-dev-sha256-a626282b8084ecc62ebba5febe44ca577797a405cb9d4bb334e68fa58ebeda00`.

The library skips were the live KyFromAbove request and two optional
GDAL command-line comparisons. Viewer skips cover opt-in live checks.
We added no skips. WebKit closed one whole-slide page before the sample
picker loaded. Both tests passed three times in isolation and again in the
171-test run. A Sentinel-2 case timed out during concurrent browser tests.
It took 39 seconds in the successful 29-case rerun with the same 92-second
limit. The full catalog also passed that case.

The optional `npm run documentation:write` step needs the untracked
`2026-12-16T065440333Z-baseline.json` to rebuild a historical benchmark.
We kept all seven published snapshots, ran `node scripts/render-documentation.ts --write`,
formatted the generated site data and passed `npm run documentation:check`.

### Still open

- **F05** needs an [original DE5 acquisition](#reader-leads) with independent
  positions and detector samples. Converted data cannot resolve orientation.

## 0. First commit and baseline

- [x] **P01** Add `docs/registered-scientific-measurements.md` in PureJsImage. Copy the substantive checklist below with stable IDs, acceptance criteria and checkboxes. Link it from the active roadmap and the previous measurement milestone. Include a short current status, next action, base revisions and companion branches. Keep the milestone current in the same commits as implementation. Add short links in companion repos instead of copying the entire checklist.
- [x] **P02** Read `docs/application-platform.md` through its checklist, `docs/roi-geometry-and-sampling.md`, `docs/analysis-tile-runtime.md`, relevant contracts under `docs/contracts/`, `docs/verified-scientific-measurements.md`, `docs/scientific-measurement-site.md` and the source behind them. Reconcile affected architecture checklists. Inventory public capabilities before inventing new ones. Check astronomy registration, geo transforms, scientific axes, pyramid levels, tile addressing, ROI masks, reader descriptors, project replay, measurement CLI and website workers.
- [x] **P03** Run focused baselines from clean checkouts. Record existing failures separately. Capture ordinary core/optional import sizes, a representative BCF read, a large tiled read, relevant test times and existing CI selection. Use repo-pinned toolchains independently. Keep large data and working outputs outside Git.
- [x] **P04** In the corpus, inspect `docs/measurement-checks.md`, `catalog/collections/verified-measurements*.json`, existing BCF cases, `oracles/bcf_measurements.py`, gate scripts and rights records. Locate real candidates and independent readers for every format below now. Record source, availability, expected size and rights before expensive downloads. Use cached inputs first.
- [x] **P05** Establish a tiny complete vertical slice first. A generated microscope image plus a native two-channel count grid, known transform, one rectangle, verified spectrum, an overlapping patch round trip and a public TypeScript example. Build on it incrementally. Keep this first example small enough to run offline and use the production public API as it becomes available. Use it as a correctness control throughout the real-data work.

### Hand-checkable acceptance fixture

Use continuous pixel-boundary coordinates. The source image is 10 × 8, destination count grid 5 × 4. The forward map is `u = 5 - x/2, v = y/2`. Define channel values at zero-based destination indices (i, j) as `A = 100*j + 10*i + 1` and `B = 1 + i + 5*j`. Select source rectangle `[2,6) × [2,6)`. Testing native destination centers in the original ROI must select exactly (2,1), (3,1), (2,2), (3,2). Expect A = 704 and B = 44. Include the index list, mask and per-channel totals in the reference. Confirm the arithmetic independently. Add an asymmetric polygon, a boundary through pixel centers, and a case where a mirrored selection has the same ratio but different raw maps. The point is to catch plausible wrong spatial answers.

## 7. Coordinate systems and registration

- [x] **R01** Define the smallest shared, serializable 2D frame and directed mapping contract. Reuse existing descriptors, dataset identities, ROI semantics, fixed indices and project conventions. Distinguish dataset coordinates, physical coordinates, pyramid levels and display coordinates. Carry source and destination IDs, ordered axes, extent, selected plane, calibration, units, valid domain and provenance. Do not persist transient viewport pan/zoom as acquisition calibration.
- [x] **R02** Preserve integer pixel boundaries and centers at i + 0.5. Linear axis origin is the first sample center. Support shifted origins, unequal spacing, descending axes, swapped axes, reflections, anisotropic scale and non-square grids. Keep missing units unknown. Respect existing explicit unit rules. If exposing conversion, require a documented, dimensionally compatible explicit conversion and record it. Reject incompatible frames, unsupported nonlinear axes, missing fixed indices and ambiguous paths.
- [x] **R03** Implement identity, composition, inversion and point mapping for finite 2D affine transforms. Provide directionally unambiguous APIs. Check conditioning relative to scale, finite output, singular transforms, incompatible endpoints, valid overlap and out-of-bounds behavior. Map geometry bounds conservatively. Preserve the original shape semantics when a transformed rectangle becomes a parallelogram. Test forward and reverse against independently known coordinates, including negative determinant.
- [x] **R04** Accept an explicit external transform, a proven reader-derived relationship, or paired landmarks. Distinguish the provenance of each. A filename, shared container, same dimensions, shared pixel size or matching-looking contrast is insufficient evidence for alignment. Give machine-readable reasons when no defensible transform exists. Allow independent raw inspection.
- [x] **R05** Implement landmark fitting for an explicit simple model and full affine. Center and scale coordinates and use a stable small solver. Reject insufficient, repeated, nearly collinear or badly conditioned input with actionable diagnostics. Keep reflection explicit. Return model, fitted matrix and inverse, per-point residuals, RMS, maximum, units, sample count and conditioning. Reserve independent checkpoints, report their errors separately and never train on them. Flag exact minimal fits with no redundancy. Do not manufacture confidence estimates.
- [x] **R06** Allow inspection, correction, save and reload of a fit. Changing a source, plane, calibration or landmark invalidates derived results and cached previews. Distinguish fit, supplied transform and verified physical alignment. Provide a documented sensitivity analysis by perturbing landmarks within an explicit tolerance, refitting and reporting changed pixels and counts. Label this a sensitivity range.
- [x] **R07** Exercise the existing Bruker BCF microscope images, detector choices, spatial maps and summed spectra. Trace parser fields back to an actual file and independent reference. Record which relationships are proven, which need landmarks and which are unavailable. Respect vendor-invalid planes, multi-image ambiguity and partial-map support. Publish one real evidence table with field names, units, direction, assumptions and limits.
- [x] **R08** Verify a second independent acquisition or modality with different geometry. Include unequal grids, unrelated equal-sized images, a shifted origin, partial overlap, axis swap, deliberate reflection, and a wrong same-sized companion. Add deterministic forward/inverse and tile-partition checks. Keep arbitrary nonlinear registration and automatic feature matching outside the critical path.

## 8. Measure a region across instruments

- [x] **Q01** Expose a public measurement path from source ROI and directed relationship to a target dataset. Reuse `normalizeRoi`, canonical semantics, tile-local masks and the measurement plan where possible. Support rectangles and polygons first. Preserve fixed non-spatial axes. Declare behavior for ellipses, lines, points and holes. Reject unsupported geometries clearly.
- [x] **Q02** For native counting, evaluate target pixel centers against the original ROI through the inverse map. Respect rectangle half-open boundaries and existing polygon edge conventions even after reflection. Clip to valid acquisition overlap, preserve partial coverage, avoid seam duplicates, and distinguish empty intersection, invalid sample, missing coverage and true zero. Distinguish target coverage from physical area. Never interpolate counts from rendered pixels.
- [x] **Q03** Return included native pixel count, coverage information, exclusion reasons, a bounded mask or tile iterator, spectrum, named energy-window totals, units, validity and selected channels. Compute on native counts with a documented overflow policy. Distinguish counts, means, background-corrected values, densities and intensity ratios. No elemental abundance claims from an uncalibrated peak window.
- [x] **Q04** For calibrated EDS, support a full spectrum and several windows from one selected region. With missing energy calibration permit valid channel-index operations only. With only an aggregate spectrum never attribute it to a spatial ROI. Preserve partial document access. Prove overlapping windows, zero denominators, skipped rows, masked values and channels on exact bounds.
- [x] **Q05** Plan selected reads against native layout. Restrict work to the bounding tiles and participating ranges. Group packed BCF reads by scanline or block. Avoid a whole cube, full-resolution RGBA conversion or full-plane mask by default. Cache only with explicit identity and byte limits. Report planned vs actual bytes, calls, decoded work, peak retained memory, cache behavior and cancellation. Report unavoidable scans honestly.
- [x] **Q06** Add a reusable recipe separate from a bound result. Apply the same physical selection and channel definitions to acquisition B only after resolving its own identity, calibration and alignment. Refuse C with missing evidence and identify the field required. Never copy acquisition A's transform onto B merely because shapes agree.
- [x] **Q07** Exercise two real acquisitions against independently enumerated native indices, masks, count spectra and physical coordinates. If a real mapping is unavailable, use a plainly labeled supplied test transform over real bytes to check computation, keep physical alignment unverified, and pursue a genuinely calibrated pair separately.

## 9. Bounded model inputs and predictions in original coordinates

- [x] **T01** Build a framework-independent patch planner on the existing dataset, numeric tile, ROI and memory contracts. Accept physical spacing or explicit native pixel spacing, patch size, overlap or stride, ordered channels, fixed axes, output layout and dtype, padding, normalization, selected extent, optional ROI and limits. Validate all combinations before allocating. Missing physical calibration must disable only operations that need it.
- [x] **T02** Choose and report the pyramid level, actual input spacing, resampling method, exact target grid and mapping between patch, level and base coordinates. Honor native level transforms, non-integer downsample factors, anisotropic spacing and irregular last tiles. Prevent cumulative rounding drift by deriving every patch from its global position. Test the transition on both sides of a level choice.
- [x] **T03** Expose a lazy deterministic iterator with stable patch IDs, shape, data, validity mask, origin, valid core, halo and inverse mapping. Bound enumeration as well as decoded data. Support backpressure, bounded concurrency, abort and explicit buffer lifetime. Stable output must survive reordered completion, early break, worker cancellation and a second run.
- [x] **T04** Provide practical HWC and CHW layouts, explicit channel order, native and float32 paths, no normalization plus explicit per-channel scaling. Keep display gamma and contrast out of quantitative data. Record any data-derived statistics and their domain. Handle constant channels and nonfinite samples. Implement constant and one useful edge padding mode with validity independent of padded values. Use nearest for labels and an explicit numeric sampling rule for intensities.
- [x] **T05** Stitch masks or continuous predictions back through the recorded geometry. Implement deterministic crop-to-core ownership and one explicit overlap aggregation policy for scores. Never average categorical IDs. Define the output sampling grid, denominator, tie-breaks, padding, invalidity and uncovered pixels. Map points to source coordinates and handle duplicate detections at seams with a documented policy. Account for model output stride and halo or reject unsupported output geometry.
- [x] **T06** Stream completed output strips or tiles to a caller sink under a memory budget. No requirement to keep a whole-slide accumulator in RAM. Provide a bounded small-output convenience path. Reject duplicate, missing, foreign-plan and mismatched results. Bound any reorder queue. Preserve exact totals for non-overlapping ownership.
- [x] **T07** Ship runnable headless and browser examples with an identity predictor, a simple intensity threshold or deterministic classifier, and known points crossing patch boundaries. No model weights or paid APIs. Demonstrate how to plug in an external predictor by returning typed outputs. Include a small sample export with machine-readable patch metadata and a deterministic readback example.
- [x] **T08** Compare against direct processing of the whole *small* reference image. Require exact no-resample identity on valid pixels. Compare resampled outputs to an independent implementation with predefined tolerances. Test prime dimensions, odd overlap, patches larger than input, nonzero origins, channels with distinct patterns, borders, tile seams and a pyramid. Use a procedural very large source and a real tiled source to demonstrate bounded live memory at fixed patch size as extent grows.
- [x] **T09** Close the workflow. Convert a predicted mask or point back to the microscope frame and use it to select or locate an EDS measurement. Compare to the known source object. Expose the exact intermediate geometry so a downstream tool can reproduce it.

## Public API, CLI, saved jobs and independent replay

- [x] **J01** Keep the shortest public TypeScript path discoverable. Extend the current optional measurement and analysis exports and `inspect → plan → run → verify` workflow. Avoid a second CLI, duplicate project format or generic plugin system. Keep filesystem code in Node-only entries. Document the smallest runnable example of each operation.
- [x] **J02** Inspect both sources, possible frames, companion status, permitted operations and missing evidence. Plan with explicit units, landmarks or alignment reference, selected region, expected shape, known and unknown costs and limits. Return small JSON by default. Put arrays and masks in durable files. Permit preview without authorizing a verified result.
- [x] **J03** Save exact source and companion identities, selected datasets, planes, transforms, landmark provenance, masks, operations, normalization, overlap rules, versioned parameters, costs and required artifacts. Separate instructions reusable across files from immutable acquisition-specific evidence. Preserve existing project and bundle readers. Regenerate build identity via the existing script only when needed.
- [x] **J04** Allow an explicit, bounded, opt-in numeric subset to replay ROI or patch results independently. Keep integrity, subset replay and original-source verification distinct. A replay of supplied predictions can verify placement and aggregation without proving external inference. State this clearly. Never embed full source files silently. Keep local paths and private metadata out of shared examples.
- [x] **J05** Replay a web export through the installed CLI, a CLI export in the browser and both through independent Python. Compare arrays, coordinates, masks, counts, exclusions and summaries. Change a source, transform direction, axis, companion, mask or patch ID and show the first relevant discrepancy. Retest preserved legacy v1 jobs without rewriting fixtures.
- [x] **J06** Provide a copy-paste shell recipe and one compact TypeScript batch example that operate on a folder of A, B and C. Preserve independent per-input status, exact refusal codes and successful outputs when one file is unsupported. Demonstrate success JSON on stdout and diagnostics on stderr with correct redirection. Verify commands against a clean install of the actual packed tarball in a directory containing spaces.

## Reader expansion in the same library branch

Pursue all four targets. Make EDAX the first new real reader because it directly tests M7 and M8 outside Bruker. Follow the existing reader catalog, detection, inspection and capability contracts. Check whether main or another merged change now covers part of each. Extend it rather than starting over. Source links are research leads. Verify the actual schemas, rights and files before claiming support.

- [x] **F01** EDAX TEAM / Genesis. Start with [RosettaSciIO EDAX](https://hyperspy.org/rosettasciio/supported_formats/edax.html). Read the supported SPD spatial count data, SPC spectrum and IPR image/calibration companions through explicit resolvers. Compare map orientation, native bins, byte width, axes, units and selected spectra. Remove, replace and mismatch each companion independently. Report which count, energy and distance operations remain justified. Do not infer co-registration from a matching basename.
- [x] **F02** Demonstrate an EDAX ROI spectrum and a second acquisition or variant if available. Connect it to the same public analysis and website path as BCF. Keep count-only operation usable without optional metadata. Include real multi-file browser selection and a directory/explicit-companion CLI example.
- [x] **F03** FEI / Thermo MLA xpoints and JKF. Investigate [reader documentation](https://hyperspy.org/rosettasciio/supported_formats/mla_xpoints.html) and the [Kindisch dataset](https://rodare.hzdr.de/record/4896). Identify record and companion variants before coding. Implement lazy access to supported variable-length records, points, spectra, frame and grain associations. Preserve repeated measurements. Build a bounded offset index keyed to exact source identity with explicit invalidation. Verify random records, frame joins, duplicates, calibration source and behavior when a companion is absent. Never silently rasterize sparse observations.
- [x] **F04** Tofwerk fibTOF. Start with [RosettaSciIO Tofwerk](https://hyperspy.org/rosettasciio/supported_formats/tofwerk.html). Reuse HDF5 infrastructure to expose independently confirmed stored peak counts, axis order, physical coordinates and supported mass metadata. Compare a depth profile, calibrated mass window or explicit bin selection and a spatial slice across chunks. Check memory and decompression reuse. Label stored peaks accurately. Leave raw-event reconstruction out unless independently established.
- [ ] **F05** Direct Electron DE5. Read `docs/scientific-roadmap-progress.md#why-de5-is-open` and follow original-source leads. Require an original camera file and independent values at asymmetric scan positions, detector orientation, scan order, coordinate shape, axis scales and units. Implement supported variants if evidenced. A generic HDF5 transpose or converted file is insufficient. If blocked, document specific sources checked, missing data and exact future acceptance procedure. Continue the rest.
- [x] **F06** For each verified implementation add detection and ambiguity tests, public entry point, inspection, bounded reads, resource limits, real-file evidence, tiny deterministic offline examples where justified, data and metadata comparisons, documented partial support and refusal behavior. Update generated reader catalog, capabilities, API docs, browser registry, format pages, examples and coverage via existing tools. Exercise clean Node and browser imports. Never count file extensions as separate capabilities.
- [x] **F07** When a candidate lacks accessible evidence, keep research notes concise, record exact limits, and redirect effort to another independently sourced variant of a supported target. Prefer a second producer or acquisition mode that exposes a real limitation. Keep the original candidate's status honest. Do not add speculative public readers or filler fixtures.

## Corpus and numerical ground truth

- [x] **C01** Create a small deterministic offline control collection and a larger opt-in real-data collection using existing catalog and measurement tooling. Distinguish logical datasets, companions, regions and repeated windows. Start with known BCF inputs and compare independent decoder capabilities before selecting examples. Keep the existing measurement gate and previous published comparisons intact.
- [x] **C02** For each source record provenance, versioned upstream locator, rights per asset, privacy review, required companions, exact bytes, SHA-256, acquisition mode, what this case adds and how to reproduce it. Respect mirror and cache policy. Never vendor large or uncleared assets. Keep references download-only when appropriate. Public website samples need explicit redistribution rights and attribution. Generate clearly labeled controls when redistribution is unavailable.
- [x] **C03** Write an independent small reference implementation for transform fitting/checkpoints, inverse center membership, spectra and patch reconstruction using existing Python or simple independently derived arithmetic. Read actual original inputs with independent tooling wherever possible. Do not feed the library's derived mask, transform solution or selected channel list back as expected truth. Record which inputs are stipulated and which are independently observed.
- [x] **C04** Include the hand calculation, asymmetric fiducials, a mirrored plausible-wrong case, equal dimensions but unrelated data, shifted calibration, descending axis, partial overlap, no energy calibration, an invalid map, non-square sampling, seams and edge padding. Combine cases efficiently. Check numerical arrays and shapes individually, masks and categorical decisions exactly. Document quantitative tolerances before seeing the implementation output.
- [x] **C05** Add real cases for each format with available evidence and at least two independent acquisition geometries for cross-frame work. Keep one acquisition or variant held out during development where possible. Resolve at least one meaningful reader disagreement by tracing bytes and conventions. If no disagreement is observed, record that result. Never adjust expectations to match PureJsImage without independent proof.
- [x] **C06** Revisit the original corpus breadth goal. Inspect current coverage, rank ten single-case families by the consequence of another acquisition, and pursue available second cases with different scan orders, physical scales, compression, firmware or companion layouts. Prioritize the milestone formats and add useful sources only. Report attempted, blocked and successfully verified additions separately. No quota padding.
- [x] **C07** Extend existing independent checks to reopen one library/CLI export and browser-produced ROI and patch results. Keep repeatable offline tests tiny. Use cached or opt-in larger comparisons locally. No external downloads or heavy Python matrix in the main repository's normal PR lane.
- [x] **C08** Follow `docs/measurement-checks.md`. For local iterations build the sibling library and run `npm run check:measurements -- --library ../PureJsImage` without the pinned revision argument. Never switch the active implementation checkout back to a historical pin. For hosted cross-repo validation pin the exact pushed, tested implementation SHA following the existing pattern. Record compiled identity. Avoid a pin-update loop for documentation-only commits.
- [x] **C09** Regenerate derived files with `npm run corpus -- build-index`. Run `npm run check`, independent oracle tests and relevant report commands. Compare to a verified baseline under the same conditions. Report changes in families, unique real acquisitions, independent numerical cases, verified refusals, coverage gaps and vendored bytes. Keep raw downloads and temporary reports outside Git.

## Website documentation and working demos in PureJsImage

This is a required deliverable. The primary repo has to demonstrate the complete science workflow even if the standalone app cannot run. Use the existing Astro site, visual language, navigation, guides, workers, documentation generators and Playwright setup. Reuse controls and sample assets across demos. A cohesive linked workbench with distinct deep links is preferable to three disconnected applications.

- [x] **W01** Build a clear landing page for linked measurements with a useful live example one click from the scientific section. Add discoverable entry points from the homepage, relevant format pages, EDS guide, measurements, analysis/ROI references, CLI, API, README and related pages. Preserve existing public URLs. Add current Markdown equivalents, search terms, canonical URLs, sitemap and agent-facing indexes. Keep the already published versioned reference accurate and new APIs clearly labeled as development builds.
- [x] **W02** Registration demo. Open a deterministic example without requiring an upload. Show two actual image planes, linked crosshairs with pixel and physical coordinates, paired landmarks, transform direction, fit model, withheld errors, valid footprint and an adjustable overlay. Permit adding, moving, disabling and resetting landmarks. Show a bad fit, missing registration and how to recover. Include a mirrored/offset example where visual coincidence is misleading.
- [x] **W03** ROI spectroscopy demo. Draw and edit a rectangle or polygon on the microscope image. Show mapped boundary and the actual included detector centers on the second grid. Display the spectrum, editable energy or bin windows, totals, sample count, units, exclusion reasons and read budget. Let the user perturb a landmark and see exactly which pixels and counts change. Show aggregate-only and uncalibrated cases. Make it possible to open local BCF and supported companion sets with deterministic source selection.
- [x] **W04** Patch demo. Use a genuinely tiled or multiresolution example. Show grid, chosen level, spacing, selected patch, overlap, halo, valid mask and edge padding. Let users change size, overlap, spacing and channels. Run identity and threshold predictors, toggle the stitched overlay and error view, inspect seam points in original coordinates and inspect memory/read counters. A deterministic predictor must be labeled accurately. Export a small plan and results.
- [x] **W05** Link the demonstrations. Select a particle on the reconstructed mask, inspect its corresponding detector spectrum, save a job, then reopen and verify it in the existing verifier. Include a downloadable example, exact CLI commands, TypeScript and a readable explanation of what is verified. Show a changed calibration or wrong-source refusal. Offer real redistributable samples where rights permit, plus obviously labeled synthetic controls. Provide a local real-data recipe when public redistribution is impossible.
- [x] **W06** Write concise task-oriented guides for registration, cross-frame ROI spectra, patches and stitching, every new verified reader, companion resolution, and independent replay. Include a worked numeric example, coordinate diagrams made from real geometry, limitations, errors and remedies, units, edge rules, memory implications, credits and exact commands. Use the real package's public imports. Test code copied from the docs against a packed install.
- [x] **W07** Keep scientific content prominent on desktop and usable on a narrow phone. Provide keyboard and numeric alternatives to dragging, labeled controls, focus handling, readable axes and legends, accurate pointer mapping under zoom and high DPI, responsive layouts, loading/error/empty states, cancel/reset, and contrast beyond color alone. Protect interactivity with workers, bounded previews, progress and stale-result rejection. Lazy-load optional reader code and sample bytes only where needed.
- [x] **W08** Use local resources. Never send user files, names, metadata or derived data to a service. Confirm the example still works offline after resources are loaded. Verify no unexpected requests on local file selection or export. Build the site with no sibling corpus or viewer checkout present. Verify all sample links, sizes, digests, provenance and download contents.
- [x] **W09** Test the built site via `npm run docs:build` and the existing `npm run test:measurement-site` suite. Drive Chromium, Firefox and WebKit locally. Exercise real interactions, imports, downloads, reload, cancellation and recovery. Assert visible numbers, coordinates and independent exported results. Inspect desktop and phone screenshots yourself, fix clipping and visual defects, and provide a few useful screenshots in the primary PR. Keep bulky traces and redundant snapshots out of Git.

## LabViewer | small, useful and locally runnable

Treat this as a consumer of the successful primary implementation. No releases are required anywhere. Do not hold the library or corpus PR open waiting for this integration. Do not rebuild the application.

- [x] **L01** Read LabViewer instructions, product and architecture docs. Target `apps/science`, its existing Materials Workbench, ROI flow, results and imaging worker. Leave Atlas, gallery, AI services, accounts and deployment alone. At planning time the viewer uses Node 24, pnpm 11 through Corepack, with PureJsImage 0.26.0 in `packages/imaging`, `packages/materials-analysis` and `packages/workspace`. Recheck the live manifests. Respect each repo's own Node version.
- [x] **L02** Provide a **single documented local command** from LabViewer, e.g. `corepack pnpm dev:science:local -- ../PureJsImage`, after the ordinary per-repo prerequisite installs and sibling build. Reuse an existing script if available. The default sibling path should work without configuration. No registry release, tag, merge, personal credentials, manually edited lockfile or global npm link. Make a missing build point to the exact next command.

### Preferred local consumer procedure

1. In the library checkout use its own Node version and existing install procedure. Run `npm run build` and `npm pack --ignore-scripts --json --pack-destination <temporary-directory>`. Use the actual returned filename. Keep the archive out of Git. This uses the newly built public package even when the version string matches a published version.
2. In LabViewer, use its own Node and pnpm. Prefer a simple existing local override. Otherwise implement a small opt-in helper that stages a disposable copy of the current viewer sources, including the changes being tested, outside the worktree. Exclude secrets, caches, node_modules, large datasets and generated output. In that copy only, point every direct PureJsImage consumer at the same packed archive using the workspace override or temporary file dependencies. Use the normal workspace install with a temporary lockfile adjustment in that copy. Allow ordinary dependency installation, never require fetching the unreleased package from npm.
3. Use a unique artifact name or fresh staging directory for each different build. Verify all runtime consumers are resolving the intended packed implementation via public imports and a known measurement. Check the browser worker too. A printed version alone is inadequate. Avoid stale Vite or pnpm caches. Keep normal manifests and tracked lockfile unchanged. Document refresh and cleanup. If a simpler solution achieves those properties, use it.
4. Start the existing Science app in local mode with the linked feature enabled. Provide the equivalent noninteractive command to test it. Show the exact commands actually run, selected checkout, port and example entry point in the README and PR. If staging is a snapshot, say when to rerun it. No requirement for live syncing both repositories.
5. Keep the normal viewer build and tests working with its published dependency. Prefer a small opt-in provider or existing composition seam selected only in local mode, with an honest unavailable state when the new capability is absent. Resolve this at build time if a missing package export would break bundling. Never import private library paths, copy its numerical implementation, add fake declarations to make a broken build pass or ship a machine-specific path. Do not commit a dependency on an unpublished version. If needed, isolate the new integration in the local example mode and document the one change for promotion after publication.

- [x] **L03** Implement one polished Science workflow. Open the example pair or compatible local acquisition, choose an existing ROI or draw one, inspect calibration and linked markers, see spectrum and counts in an existing results panel, export a compatible job and reopen it. Reuse the base library fit, masking and measurement code. Keep live objects and heavy processing in `packages/imaging` and its worker. Keep UI state bounded and respect undo, redo, cancellation and changing files.
- [x] **L04** If the main flow is solid, add a modest patch-grid or stitched-mask preview sharing the same image coordinates. Prefer a focused useful viewer integration over porting every site control. No independent reader, model runtime or parallel viewer architecture.
- [x] **L05** Verify clean default build behavior and a local packed consumer separately. Run applicable repo checks, a focused browser test, exercise a wrong pair and cancellation and compare the exported job with CLI and site results. Close the dev server after verification. If the viewer has an unrelated baseline problem, record evidence, reproduce with its original dependency and keep the smallest useful integration. Continue primary repo and corpus work regardless.

## Performance, evaluation and CI discipline

- [x] **V01** Benchmark a real BCF ROI, repeated windows, a second format, overlapping patch extraction and tile reconstruction. Compare naive versus grouped reads and cache on/off on identical inputs. Use tiny, edge, sparse and dense selections. Distinguish cold/warm runs, logical bytes, actual transfers, request counts, decompressions, output bytes, peak owned live memory, process memory and elapsed time. Record exact environment, inputs and commands. Check numerical equivalence before claiming improvement.
- [x] **V02** Demonstrate bounded behavior on an input larger than the memory budget without committing a massive fixture. Use a deterministic procedural source plus an actual tiled file where available. Test cancellation during reads and output, memory pressure, reuse after failure and rejection of an impossible plan. Account for source-identity passes separately from numerical processing. Avoid machine-specific timing assertions in CI.
- [x] **V03** Validate the artifact-value thesis with a small independent task set. Include a correct pair, unrelated pair, partial BCF, missing calibration, shifted or mirrored geometry, overlapping patch seams and a second acquisition. Supply task text, reference inputs, exact scoring and expected refusals separately. Score native indices, coordinates, masks and intermediate values. Test that the scorer rejects a visually plausible wrong answer.
- [x] **V04** If an existing authorized fresh-context harness is available, run a compact blind comparison of the new documented workflow and an independent approach with identical outputs and inputs. Recheck strict file delivery, especially stderr diagnostics. Report first-pass correctness, silent wrong results, setup and repeat work, interventions and observed time/tokens when available. No paid or external model calls, fabricated trials or savings claims. A runnable offline task pack and honest unrun status are sufficient when the harness is absent.
- [x] **V05** **Keep CI fast.** Reuse current jobs, fixtures, the existing Node 26 built site and Chromium smoke selection. Prefer extending an existing end-to-end case. Add only the cheapest distinct numerical protection required. Do not create a new always-on matrix, provision the viewer in core CI, duplicate builds, download large files, run inference, or install scientific Python in standard library PR CI. Avoid broad path triggers and sprawling tests that assert implementation details. Keep the larger browser, corpus and performance checks local or in existing dedicated lanes.
- [x] **V06** Record the incremental smoke duration and longest running job before and after where comparable. Aim for roughly ten extra seconds or less on the existing Chrome job, with no new always-on job. Optimize any material regression, retain high-value correctness assertions, remove duplication and document unavoidable cost. Do not add flaky wall-clock thresholds. Verify unrelated docs and codec-only changes still select appropriately. Check the demo-only path too.

## Final integration and handoff

- [x] **H01** Review the complete diff against all three bases. Remove unused abstractions, redundant tests, speculative flags, scaffolding, generated noise, stale TODOs, accidental dependency changes and dead examples. Review all new exports for portability and packed resolution. Check ordinary image imports do not pull in new scientific readers, CLI or viewer dependencies. Report measured size differences.
- [x] **H02** Run repository-required gates and focused benchmarks. For PureJsImage include `npm run check`, relevant browser/type lanes, package consumers, measurement build identity, real examples and the built-site suite. Run wider gates where required by touched shared code. For the corpus include `npm run check`, deterministic regeneration, the offline comparison and independent verification. For the viewer use its own applicable pnpm gates. Distinguish local, hosted, skipped and blocked results. Fix actual failures without weakening assertions.
- [x] **H03** From a clean consumer reproduce a complete public journey from fresh install or local tarball through inspection, registration, measurement, patch prediction, export, verification and expected refusal. Verify a website sample against the CLI and independent oracle. Verify the primary repo functions with neither sibling present. Check staged LabViewer mode independently with the same library revision.
- [x] **H04** Push the final implementation and pin the tested core revision in the corpus workflow where appropriate. Cross-link the draft PRs, include reproduction commands, honest limitations, numerical evidence, screenshots, sample credits and performance deltas. Check live CI on the actual heads and fix failures attributable to this work. Keep already passing implementations stable while other repos finish. Never mark unobserved checks as passed.
- [x] **H05** Finish the milestone with a concise evidence table, exact revisions, commands, remaining gaps and what would unblock them. Reconcile every checkbox. If everything actionable is complete, stop. Do not invent extra scope. Return a compact summary with PR links, what I can try first, exact local startup commands for the website and LabViewer, supported format variants, real versus synthetic evidence, CI impact and unresolved risks.

## Starting measurements

Run `npm run build` and `node examples/registered-measurements/control.ts`.
The four pairs are (121,8), (131,9), (221,13) and (231,14).
The 5 × 4 mask rows are 00000, 00110, 00110, 00000.
The identity control reconstructs all 80 samples.

The new path can reuse descriptor plane validation, normalized ROI semantics,
numeric tiles, native spectral layouts, content identities, v1 project bindings,
measurement directories and worker cancellation. Star matching estimates its
own correspondences. Geo affines use the same six coefficients but have CRS
and pixel interpretation rules. Neither establishes microscope alignment.
Existing BCF eagerly indexes complete packed records and can expose only an
image and aggregate when spatial data are unsupported. The old ratio job
takes one rectangular pixel selection. Keep its replay semantics unchanged.

On Node 26.15.0 at the bases above, `npm run size:check` reported 28.2 KiB
for the initial core chunk, 99.7 KiB for execution, 265.4 KiB for scientific,
304.5 KiB for analysis, 466.4 KiB for measurements and 54.0 KiB for BCF
(minified). The measurement, ROI, tile runtime and BCF suites passed 170
tests in 11.78 s. The built Chromium site passed 24 in 28.0 s, including
four CI smoke cases (5.8 s separately). CI selects the existing built site
on Node 26. The corpus passed `npm run check` with 713 cases and 35 collections.
The full measurement check passed 29/29 twice (library and Python), 49 Python
tests and three evaluation tests. The 16 × 16 BCF comparison took 466 ms.
Compiled tree SHA-256 was `50be133655836c4421e8d92894fea1f2bad88f87ce41e78ff24b75fc333e1a2f`.

A cold read of the CMU small region SVS at (161,113), 513 × 389, returned
598,671 components totalling 146,399,445 in 68 ms including open (79,408 KiB
process high water). The slide is 2220 × 2967. These are local observations,
not CI thresholds.

## Directed frames and masks

Import `purejsimage/analysis/measurements/registered` from PureJsImage 0.28.0.
`tests/registered-measurements.test.ts` covers endpoint, conditioning, checkpoint,
reflection, gap, invalid sample, exact edge, cancellation and partition tests.
The source-bound ROI stays in its original space. `mapPoint` extrapolates finite
coordinates for drawing, while `planRegisteredRegion` clips membership against
every frame along the path. No viewport state is a frame. A physical mapping
requires an explicit shared reference and matching units. The landmark fit
uses centered, scaled coordinates and a two-column QR solve for affine fits.
The sensitivity range samples four displacements of one fitted point. It
does not estimate confidence.

## Patch execution

`tests/registered-patches.test.ts` checks direct identity over 17 × 13,
a 2.5 × 2 pyramid transition, a bilinear ramp, CHW, halo, odd overlap,
reordering and a procedural 100,000 × 100,000 input with a 2,000,000 byte
patch limit. Core ownership emits one tile per prediction. Score means
retain at most the current patch band. Both modes reject duplicates, missing
IDs and unexpected output stride. A sink should commit only after success.

## Source review and first control

The existing corpus has eight Bruker BCFs locally with an independent parser in
`oracles/bcf_measurements.py`. The previous 29-case gate stays separate. We used
RosettaSciIO 0.16.0 as a second reader for new microscope data.

| Source | Access and size | Decision |
| --- | --- | --- |
| [EDAX test data](https://github.com/hyperspy/rosettasciio/tree/bc254db14cd7d4d23169b11aeb622a0a7eac1fbe/rsciio/tests/data/edax) | 36,543,564-byte ZIP, SHA-256 `fdf845254df324cf421b75d319e8050f7904cf6ec9bbe81adad17ae5345cb580` | Download only. Redistribution rights unclear. Do not copy instrument metadata into demos. |
| [Kindisch](https://doi.org/10.14278/rodare.4896) | 15,821,751,662-byte ZIP, CC BY 4.0 | Read just the directory and 1,695,170 bytes for sample 3 X-Ray. Keep the original external. |
| Tofwerk | [NexusLIMS](https://github.com/datasophos/NexusLIMS/commit/ab2b4077aa2d6463d3f05afa22b4a321b9c5e039), 4,341,307 compressed bytes, data rights unconfirmed. | Keep the archive external. Check the opened file against stored peaks, and refuse the raw variant. |
| DE5 | A camera sidecar names an unavailable original. Size and rights unknown. | Synthetic and converted examples cannot establish support. |

After `npm run build`, run `node examples/registered-measurements/control.ts`.
The generated GSF and SPD pair uses actual public readers, a four-pair fit and one
held-out point. Identity reconstructs all 80 pixels. Threshold 128 gives one 4 × 4
region at (2,2). The seam point (4,4) has one owner. Independent inverse-center
enumeration gives mask rows `00000 00110 00110 00000`, flat indices 7, 8, 12, 13,
and totals 704 and 44. On a separate proportional grid, the correct 88/44 and
mirrored 80/40 have the same ratio. Check indices and raw sums.

Both original SPD files store little-endian uint16 bins in Y, X, bin order.
At zero-based X=3 and Y=2, the reader and RosettaSciIO sum 388 counts
for `spd_map` (2,500 bins, 0.005 keV step) and 2,069 for
`spc0_61-ipr333_xrf` (2,000 bins, 0.01 keV step). SPC provides energy,
IPR provides relative X and Y steps. Either can be absent. An explicitly selected
missing or mismatched sidecar fails that open. Reopen with the verified subset.
Pin known digests to detect same-name replacements. A stored SPC spectrum can
differ from the sum over the SPD map. It has no spatial assignment.

## Sparse measurements

In the Kindisch sample 3 X-Ray pair, all 2,981 observations matched a JKF
offset, byte count, position, size and backscatter fields. The first scan
builds a 135,168-byte index and hashes the content. A read then loads only
the requested records. Close the document to invalidate that index. Reopen
with the SHA-256 of each original to detect replacements. Files below 4 GiB,
at most 1,048,576 observations, JKF v4 up to 64 MiB, and a 16 MiB per-particle
decode ceiling bound this implementation.

| Record | X, Y | Frame, particle, grain | Sum over 2,000 bins |
| ---: | --- | --- | ---: |
| 0 | 68, 363 | 151, 1, 2 | 3,057 |
| 1 | 121, 364 | 151, 1, 6 | 3,033 |
| 2111 | 295, 345 | 151, 8, 3 | 3,352 |
| 2980 | 32, 499 | 151, 9, 214 | 3,372 |

RosettaSciIO agrees on counts and joins. We leave bins and positions in
index space because the reference reader supplies default calibration.
The original sample contains uint8 records. Generated tests also cover
mixed widths, repeated positions and short spectra. Missing trailing bins
use the explicit uint32 no-data value 65,536. A missing JKF leaves the
raw fields and spectra available without grain or particle assignments.

## Bruker evidence

Inspected all eight original corpus containers with the TypeScript reader
and RosettaSciIO's BCF reader. The following fields are in `EDSDatabase/HeaderData`
unless a binary member is named. The [reader](../src/scientific/readers/bcf.ts)
keeps stored and spatial counts separate.

| Field in the original 16 × 16 file | Value and direction | Interpretation |
| --- | --- | --- |
| Unnamed `TRTImageData`, `Plane0`, `Width`, `Height` | uint16 microscope plane, X then Y | Named auxiliary arrays are separate. The image is usable in pixel coordinates. |
| `XCalibration`, `YCalibration`, `ImageRect` | 0, 0, empty | No directed image-to-detector transform. The common shape cannot prove registration. |
| `TRTSEMData/DX,DY` | 0.966497572879044 and 0.966497572879043 µm per increasing map index | Comma decimals in the file. Relative to the first center. An absolute stage origin is unknown. |
| `DetectorCount`, `SpectrumData0/TRTSpectrumHeader` | 1 detector, 2,048 channels, `CalibAbs` −0.47095867 keV, `CalibLin` 0.009997 keV per bin | Channel k is at origin + k × step. Include centers exactly on a window endpoint. |
| `EDSDatabase/SpectrumData0` | Height, width, then scanlines with explicit X indices | Spatial spectra require a complete, unique row index. The XML total differs from the spatial sum in four bins. |

The 30 × 30 map differs from the aggregate in 188 bins. The 50 × 50
map agrees and has unequal X and Y steps. P45 has two image choices.
The TEM sample lacks 13 spectra across 10 rows. The Hitachi and EDX/EBSD
maps are incomplete too. EDX/EBSD marks its plane invalid despite complete
line counters. Only this flagged file has nonzero X and Y image calibration,
and its image rectangle is also empty. None of these observations establishes
a physical registration. Multiple detectors remain unsupported for spatial
counts. Inspect individual stored spectra instead.

A supplied horizontal test reflection on [2,6) × [2,6) gave 1,345,
330,596 and 6,070 counts on the 16, 30 and 50 square maps respectively.
The first P45 image gave 458. The 4 × 3 over16bit map has partial overlap
with two detector centers and 29,675,809 counts. All five subset replays
passed. These are computation checks over real bytes.

The offline browser check uses the first two windows of corpus case
`30`. Each engine first asked for alignment and rejected a three-window
request in the two-window editor. With the test reflection, the first
four indices were 84 through 87. The 16 spectra gave 48,899 counts
at 0.42 to 0.69 keV and 10,823 at 0.56 to 0.84 keV. All eight files
matched the CLI. The three ZIP files had SHA-256
`72e978d8a74c62df313a840775455598fb564826fa2f104e4c3267f2b145b16b`.
Independent Python replay, original verification and subset verification
passed. Switching to the TEM file reported
`MISSING_SPATIAL_COUNTS` and cleared the previous result.

## Saved executions

Use `node examples/registered-measurements/prepare.ts pairs` followed by
`node examples/registered-measurements/batch.ts pairs`. The same physical
recipe gives (704,44) on A and (708,44) on shifted B. C returns
`UNSUPPORTED_OPERATION` with `MISSING_ALIGNMENT` on stderr and a nonzero
exit. A and B keep their independently verified directories.

The v1 project binds the selected image and detector with content hashes.
Reopening a job checks the direction, fit, plane, patch IDs, geometry and
mask. Optional numeric replay is limited to 16 MiB across both subsets.
The supported job profile accepts complete unsigned map spectra. Direct
streaming also reports invalid or missing values. Counts are summed exactly
through the largest safe integer, with overflow refused. Window sums can
overlap. A count is neither a mean nor an elemental abundance. No ratio
is computed in this profile, so a zero-count denominator cannot yield an
abundance estimate. Existing peak-ratio tests cover denominator masking.

## Allende 69-G

The [Illinois SEM data](https://publish.illinois.edu/allendedata/sem-data/)
and [scan guide](https://publish.illinois.edu/allendedata/how-to-use-this-website/)
identify backscatter and X-ray scans. Use slide 2 of the
[location index](https://publish.illinois.edu/allendedata/files/2025/04/Scan-Locations-1.pptx)
and the [69-G folder](https://uofi.box.com/s/o4l6syakonhcxmjbx8rmdg6i40mp4mlh).
Keep the four originals local. Run
`node examples/registered-measurements/allende.ts /path/to/69-G new-result`
after building. The SPD references a different instrument filename. The
example requires the known IPR digest and then checks the complete pair ID.

The 1024 × 800 detector stores 1,500 uint8 channels per pixel. RosettaSciIO
confirms the 0.01 keV step and relative steps of 0.069183 and 0.068591 µm.
The image is a bottom-up grayscale BMP. Equal dimensions hide a large Y
offset. The example pairs dark features in the backscatter and total-count
images using pixel centers. Four landmarks give a similarity fit from image
to detector with RMS 2.80 detector pixels. Three separate checkpoints give
RMS 4.71 and maximum 5.90. These are analyst choices for testing the method.
The files provide no independently certified alignment.

The polygon selects 313 detector centers, 94,393 counts, including 24,298
in 1.595 to 1.895 keV and 1,368 in 6.195 to 6.595 keV. Move the first
destination landmark four pixels left, right, up and down, and refit each
time. The sensitivity ranges are 23,837 to 24,842 and 1,346 to 1,401.
This calculation measures the effect of one choice. It gives no confidence
interval. The saved job reads 469,500 native bins in 18 calls. With image
patches, execution transfers 586,632 bytes. The two separate identity
passes each read 1,229,642,604 bytes.

## Reader leads

- Tofwerk fibTOF. [NexusLIMS 90](https://github.com/datasophos/NexusLIMS/commit/ab2b4077aa2d6463d3f05afa22b4a321b9c5e039)
  identifies two anonymized instrument files in its test archive. At
  `1ce2effd1491891e0b1e0f0c350ce061711c7baa`, the opened variant contains
  10 × 64 × 64 × 259 Float32 peak intensities. RosettaSciIO 0.16.0
  (`nominal_peak_data`) matches h5py exactly over the full array, including
  quarter increments. The raw variant lacks stored peaks. The installed
  reader refuses it. Keep both files download-only. See the [depth profile
  and mass window example](measurement-tofwerk.md).
- DE5. [spyde 162](https://github.com/directelectron/spyde/pull/162) and
  [164](https://github.com/directelectron/spyde/pull/164) describe camera
  data. Generated scan-first arrays and column coordinates do not prove
  an original camera's orientation. Follow the [existing procedure](scientific-roadmap-progress.md#why-de5-is-open)
  with an original and independent detector values at asymmetric positions.
  [A CeleritasXS metadata file](https://github.com/hyperspy/rosettasciio/blob/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/mrc/info.txt)
  names `20230925_01497_movie.de5`. It lists 16,384 frames and 8 × 32 scan
  positions. The unrelated MRC cannot establish which frames belong where.
  The [vendor dataset](https://doi.org/10.5281/zenodo.21632101) uses converted
  formats. Neither the twelve public vendor trees nor their release assets
  yielded an original. The [LiberTEM 16 × 8 example](https://github.com/LiberTEM/LiberTEM/issues/1675)
  documents capture settings only. A rectangular, unconverted camera file
  with known positions, rights, camera version and scan order would unblock
  this. Pin its hash. Compare h5py and SpyDE at (1,2), (2,1) and a corner.
  Distinguish detector samples (3,7) and (7,3). Check the four coordinate
  shapes, signed steps, units, flyback and unwritten frames.

The RosettaSciIO registry, [LiberTEM examples](https://libertem.github.io/LiberTEM/sample_datasets.html)
and searches of Zenodo, Figshare and GitHub yielded no verified DE5 original.
[Wei et al.](https://www.nature.com/articles/s41467-026-69095-8) recorded
Celeritas-XS scans but list spreadsheets as source data. Public EMPIAR, OSF
and Dryad metadata supplied no additional original. No author contact was made.
The Illinois acquisition exposed the one-byte EDAX variant and renamed companion.

## Independent raw reads

The companion corpus verifies 16 cases using 31 distinct
blobs, including 10 new generated blobs totaling 16,560 bytes. The
TypeScript comparison and the independent Python checks passed 16/16.
The 4,096-bin standalone SPC was held out until comparison. All values
matched, including the empty stored spectrum beside the nonempty EDAX map.
The larger archive allowance applies only to the two selected ZIP members.

Opening the first CLI export with NumPy found a vector header with an integer
instead of a tuple. We corrected the writer. NumPy now opens all five arrays
for both controls with `allow_pickle=False`. The shapes are (2,), (2,2),
(4,2), (12,2,6,6) and (2,8,10). The legacy plane and stack headers remain
unchanged. The 103 focused tests include the original golden measurements.

## Independent geometry and second acquisitions

The corpus `1b9aa6f` check ran against library `5fadb904`. NumPy used
least squares on the stipulated pairs, enumerated native centers, checked
every bin and recomputed patch inputs, validity, predictions and overlap.
Both 16-case comparisons, 15 CLI experiments, 53 Python tests and three
evaluation tests passed. Use the companion `docs/measurement-checks.md` runbook
in a sibling checkout for the inputs, numerical tolerances and commands.
A swapped-axis polygon on the control selects 13 positions, including
centers on its edges. Counts were 2,053 and 127. Allende reproduced 313
positions and 94,393 counts with its held-out errors. The Bruker test
reflection matched the five complete maps. Three others refuse registration.

The [HDF5 specification](https://support.hdfgroup.org/documentation/hdf5/latest/_f_m_t4.html)
includes alignment padding in version 1 object header messages. Two Oxford
6.0 scans use that layout with the same 125-byte allocator message seen
in checksummed version 2 headers. Accept the three zero bytes only in the
padded variant. Continue to check all twelve manager addresses and reject
driver extensions. The 166 HDF5 and H5OINA tests and both original scans
passed. The two Oxford 187-11_121 exports agree on 25,704 phase and band
values. Error-code numbering differs. Keep each source's native codes.

Corpus `2041bbf` records all ten single-case investigations, with eight
successful checks in six families. The TIA spectrum grid uses descending
Y and explicit first-center tags. The Merlin 6-bit timestamps suggest a
4 × 2 trajectory but its HDR groups the frames one per trigger. Compare
frame order without inferring a physical scan. With fibTOF, the corpus now
has 730 logical cases and 190 families. The 17 added cases include 14 external
records for 12 distinct acquisition groups and a detector mask after
grouping the two Oxford encodings. The other three are generated controls.

### Stored fibTOF peaks

The corpus `acquisition-variants` selection passed all nine entries using
the independent recipes and the built TypeScript package. The 10 × 64 × 64
scan has a relative 0.15625 µm step. At (4,7) the first bin reads 0.25 on
slice 2 and zero on all other slices. At (7,4) every slice reads zero.
Mass centers 2 and 3 Da sum to 2 at (4,7) on slice 2. The mass axis is
a lookup table. Sputter slices carry no calibrated distance.

All 2,590 chunks of the original peak array are stored. The sparse
control removes one of 48 chunks and places measured zeroes in a
neighboring mass at the same position. The reader reports the missing
chunk's coordinates and refuses the incomplete sum, with or without
a decoded cache. It still reads the actual zeroes and the generic HDF5
reader still honors the file's fill value. The NCEM and Velox entries
measure 194,957 and 212,895 minified bytes within their original limits.

Run `node benchmark/scientific/run-hdf5-windows.ts tofwerk "$file" 7`
with `file` pointing at `pfib-tofwerk opened.h5`. The independent oracle
covers every value and validity flag in seven products on a 5 × 3 crop.
The SHA-256 is `bcc452e1a263a565882938c96877c904308440e0a5ded30f925a2215345b8672`.
The two peak sums and backgrounds here exercise storage, with no chemical
interpretation. Seven isolated trials per cache budget and transport
used Node 26.15.0 on `806825de`. Every digest, read count, inflation,
cache counter and HTTP transfer matched the earlier run. Each cold file
selection made nine reads for 13,455 bytes including index pages and
decoded six 16 KiB chunks. Median cold times were 20.23, 21.46 and
21.21 ms at 0, 48 and 96 KiB. Repeats took
6.66, 7.59 and 2.27 ms. The two smaller budgets both required six reads
and six inflations. At 96 KiB the repeat incurred neither. Median peak RSS
at repeat was 109,876, 110,380 and 109,156 KiB. Closing released all cache
entries. On loopback HTTP the 8 KiB page cache covered the repeated transfers
even without a decoded cache. Repeat medians were 6.29, 6.56 and 2.04 ms.

## Reading and reconstruction costs

Use the [benchmark commands](../benchmark/README.md#registered-detector-reads-and-overlapping-patches).
The [attempt log](../benchmark/optimization-log.md#registered-measurements-december-20-2026)
includes medians, deviations and controls for Node 26.15.0 on Linux x64,
Intel i7-10700. The following results compare seven fresh process pairs
per geometry. Repeat the same two overlapping windows on the same open
document after reclaiming temporary arrays. Compare the mask, full spectrum
and both totals before timing conclusions.

| Source | Centers | Pixel to grouped calls | Numeric source bytes | Cold ms, pixel / grouped | Warm ms, pixel / grouped |
| --- | ---: | ---: | ---: | ---: | ---: |
| BCF 30, tiny | 1 | 1 / 1 | 0 | 1.24 / 1.22 | 0.41 / 0.39 |
| BCF 30, edge | 6 | 6 / 2 | 0 | 2.11 / 2.08 | 0.36 / 0.36 |
| BCF 30, diagonal | 87 | 87 / 30 | 0 | 6.28 / 5.53 | 2.33 / 1.87 |
| BCF 30, square | 900 | 900 / 30 | 0 | 20.18 / 17.31 | 16.20 / 11.97 |
| EDAX TEAM, tiny | 1 | 1 / 1 | 5,000 | 1.45 / 1.45 | 0.39 / 0.38 |
| EDAX TEAM, edge | 6 | 6 / 2 | 30,000 | 2.11 / 1.87 | 0.64 / 0.78 |
| EDAX TEAM, diagonal | 87 | 87 / 30 | 435,000 | 7.21 / 5.35 | 4.57 / 3.78 |
| EDAX TEAM, square | 900 | 900 / 30 | 4,500,000 | 31.97 / 13.08 | 26.81 / 11.33 |

The 954,648-byte Bruker input took about 14 ms to hash, then 223
requests, 888,161 bytes and four block inflations to open. Grouped
calls here mean spans over indexed memory. Each selected spectrum still
needs unpacking. The large selection expanded 1,843,200 bins, logically
7,372,800 bytes, with 24,606 bytes of live count arrays and 16,400
numeric output bytes. The 256,001,068-byte EDAX identity pass took about
1.75 s. Opening needed 456 bytes. The dense selection read 2,250,000
bins, used 30,030 bytes of count arrays and produced 20,016 numeric bytes.
Saving a job verifies every input a second time. A preview skips that
last check and cannot be turned into a project. Recording individual
samples needs a separate row and subset budget. Receipt verification
checks read spans and storage against the plan.

The CMU slide has 2,220 × 2,967 RGB samples. Red identity returned
6,586,740 unit weights and 79,040,880 output bytes including denominators.
Direct and cached output hashes matched on all runs. Both the 503 × 457
selection and the whole slide kept per-patch arrays at 186,368 bytes
and the core stitch budget at 344,064 bytes. Using `tileCache: { size:
[240, 240], maxBytes: 4194304 }` raised the extraction bound from
241,712 to 4,436,016 bytes. This opt-in pays for aligned reads outside
the patch. Cached peak managed storage grew from 1,267,200 to 4,170,240
bytes. The runtime evicted 98 entries and reused 2,676 tiles on the
whole slide. The whole-slide cold run dropped from 2,806 to 130 JPEG
decodes, 461 to 129 source requests and 4,264,538 to 1,272,250 bytes.
Elapsed medians were 5.97 and 1.85 seconds (1.10 and 3.57 MP/s).
Warm medians were 5.95 and 1.81 seconds. The file hash reads 1,938,955
bytes separately. RSS includes Node, private decoder memory and garbage.

The 100,000-square procedural test reads at most 256 rows before early
exit. The cache test cancels during a read, forces evictions under 600
bytes, compares two complete reruns with direct results and rejects an
impossible budget. The output sink test aborts after its first tile.
The independent Python resampling comparison in the corpus checks the
native grids, validity, selected inputs and reconstructed weights.

On the reviewed implementation, we repeated the seven pairs for each
selection. The same input hashes and numerical signatures matched in all
280 cold and warm runs. Dense warm BCF went from 16.28 to 11.80 ms
and EDAX from 25.07 to 11.28 ms. The small edge BCF case took
2.11 vs 2.22 ms cold. The whole slide took 5.74 vs 1.63 s cold,
with median process peak RSS of 210 vs 170 MiB. These are local
observations on the named inputs.

## Browser, CLI and independent replay

Use Node 26 and run `npm run build`, `npm run docs:build` and
`npm run docs:preview -- --host 127.0.0.1 --port 4197`.
Start at [the linked example](http://127.0.0.1:4197/scientific/registered/).
Use `#alignment` to inspect the withheld feature or `#patches` for the
tiled TIFF. The [walkthrough](measurement-registered.md) includes the
TypeScript, CLI and Python steps. The [batch recipe](measurement-cli.md#repeat-a-region-on-three-acquisitions)
keeps two valid outputs after an unsupported third input. See [EDAX](measurement-edax.md),
[MLA](measurement-mla-xpoints.md) and [patch sampling](measurement-patches.md).

| Local check | Evidence |
| --- | --- |
| Browser editing | [A bad landmark](registered/fit.png) changes the held-out distance to 1.3125 px and window A from 704 to 453. Restore returns to 704. [Phone view](registered/phone.png) uses the same physical rectangle. |
| [Tiled RGB control](registered/patches.png) | 12 storage tiles, 30 overlapping inputs. Point (20,20) is in four inputs and has one core owner. All 2,000 native locations agree with direct processing. |
| Installed package | An offline npm install in a directory containing spaces added just the local tarball. The copied CLI snippets, TypeScript examples and strict consumer type check passed. A and B wrote success JSON. C left empty stdout and wrote `UNSUPPORTED_OPERATION` with `MISSING_ALIGNMENT` to stderr. |
| `npm run test:measurement-site` | All 93 tests passed in Chromium, Firefox and WebKit. The 10 files from each browser for A matched the installed CLI byte for byte. CLI results opened and replayed in each browser. Python checked the three exports independently. Changed calibration, axis, direction, mask, ID and samples are also checked in the browser and bundle suites. |
| Real input before the GSF correction | Chromium, Firefox and WebKit each opened all four Illinois originals offline. The centered 256 × 256 image and 64 × 64 count previews kept their base coordinates. The 313 spectra and six image patches reproduced the Node result byte for byte. Each ZIP had SHA-256 `6e514a68a049b2cb8f0e03274288c21744566d7c4b460fea14385b6d9eb8ff53`. Independent Python replay passed on all three `69-G` exports. Original files and screenshots stay local. |
| CI selection | `npm run test:measurement-site -- --project=chromium --grep @smoke` went from four tests in 5.69 s to five in 7.49 s locally. The selector tests cover demo-only changes, shared files, unrelated Markdown and codec-only changes. No new jobs, downloads or Python installs in core CI. |

Set `PUREJSIMAGE_MEASUREMENT_EXPORTS` to a **new** output directory for
the full site suite. Run the corpus command from the [independent replay guide](measurement-registered.md#save-and-replay)
with `--case A` and `--bundle PATH/ENGINE/registered` for each engine.
All screenshots linked here show generated controls. Preview and overlay
pixels do not enter numerical calculations. A valid result cannot certify
physical registration or the predictive value of a threshold.

### Offline scoring and smoke cost

The [seven separate exercises](../benchmark/README.md#offline-microscope-and-detector-exercises)
ran with a scripted public API consumer. All four numeric answers and three
stderr-only refusals passed the independent Python scorer. A changed selection
with unchanged totals, swapped sample rows, a wrong seam owner and a correct
diagnostic on stdout all failed as intended. The scorer and expected refusals
live in the corpus under `oracles/score_registered_outcome.py` and
`docs/ORACLES.md`.

The corrected controls passed all seven scripted exercises. Their prompts
and inputs total 17,301 and 63,624 bytes respectively. We did not repeat
the blind trials after changing the GSF headers.

The earlier fourteen offline trials used fresh contexts, one per task and tool group.
The two groups received the same 17,235 bytes of task text and 63,576 bytes
of inputs. Each context saw one task without prior answers or the scorer.
The library group used the public API and CLI on Node 26.15.0 with guide
excerpts. One offline install of `97841b58` took 1.82 s. Its tarball SHA-256
was `97b4f68874f1689ddec7fe266f6d4dddf3218000d9e3ca00de657ae956c4d72a`.
The other group used an existing Python 3.12.13 environment with NumPy
2.5.5 and RosettaSciIO 0.16.0. Both groups reused installed tools on a
shared host. Work directories were separate. No solutions were carried over.

| Task | First submission in both groups | Library seconds | Python seconds |
| --- | --- | ---: | ---: |
| A | Correct native arrays and seams | 90.3 | 92.1 |
| Shifted B | Correct arrays with new alignment | 86.6 | 80.0 |
| Swapped axes | Correct inverse and polygon membership | 91.4 | 97.4 |
| Unrelated C | Missing alignment on stderr | 80.6 | 80.6 |
| Bin windows | Correct counts without SPC | 110.8 | 68.1 |
| Energy window | Missing calibration on stderr | 64.3 | 66.8 |
| Partial BCF | Missing spatial counts on stderr | 100.8 | 101.7 |

Each group passed 7 of 7 first submissions. No silent wrong answers, answer
retries or interventions occurred. Every unused stream was empty. Total
answer sizes were 3,105 and 4,677 bytes. These are staging-to-grading wall
times, including operator delays, parallel work and a grader launch retry
with unchanged files. Token counts and full environment setup times were
unavailable. A single attempt on each task cannot establish a speed advantage.

Isolated archives of `53ba0f49` and `e9c55108` built without either sibling
using `npm ci --offline --ignore-scripts --workspaces=false`, `npm run build`
and `npm run docs:build`. They produced 228 and 233 pages. Four alternating
local Chromium runs with `--grep @smoke --reporter=json` gave median suite
times of 5.69 and 7.49 s (+1.80 s). The longest test in each was the
homepage-to-wood journey, median 3.54 and 3.68 s. The two sites had four
and five smoke tests respectively. The earlier comparison with `806825de`
measured an increase of 1.89 s. No CI time assertion or extra always-on job
was added.

The two earlier hosted runs below each passed 35 jobs. Playwright used two workers in both.
The Chrome suite took 16.3 s before and 20.8 s with the extra case (+4.5 s).
The GitHub step took 17 and 21 s. WebKit compatibility shard 2 was the
longest job in each run. Single runs include runner variation.

| Pull request | Chrome smoke tests | Node 26 job | WebKit shard 2 |
| --- | ---: | ---: | ---: |
| [#106 at `7ff5f1fa`](https://github.com/PureJsImage/PureJsImage/actions/runs/50542063794) | [4 in 16.3 s](https://github.com/PureJsImage/PureJsImage/actions/runs/50542063794/job/155952052997) | 431 s | [661 s](https://github.com/PureJsImage/PureJsImage/actions/runs/50542063794/job/155952053350) |
| [#107 at `54eeb1e1`](https://github.com/PureJsImage/PureJsImage/actions/runs/50628812271) | [5 in 20.8 s](https://github.com/PureJsImage/PureJsImage/actions/runs/50628812271/job/156222822489) | 304 s | [588 s](https://github.com/PureJsImage/PureJsImage/actions/runs/50628812271/job/156222822820) |

### Viewer boundary

The first LabViewer tests used 0.26.0 in three packages on Node 24.16.0
and pnpm 11.21.0. The original `check:base` passed with 643 tests and
three skips. The 0.28.0 integration uses the
same [bounded ZIP transport](measurement-registered.md#save-and-replay)
as the Science site to exchange files. The library exposes it on the optional
registered entry. Ordinary image imports remain separate.

The guide and reader inventories cover all 15 measurement guides and
three new browser readers. Run `npm run bench:scientific:smoke -- --workload instrument-edax`
and repeat with `instrument-mla-xpoints`. Each generated correctness workload
emitted one block of two samples, (121, 8) at EDAX (2,1) and (256, 65535)
at MLA observation 1. The `container-tofwerk` workload reads a two by two
mass and slice selection in four chunks. These small controls check correctness.

### Local LabViewer check

In the LabViewer checkout that uses PureJsImage 0.28.0, use Node 24 with
Corepack. Run `corepack pnpm install --frozen-lockfile` and
`corepack pnpm dev:science`. Open the address Vite prints and choose
**Open linked EDS example**.
Inspect the pair, measure and select detector pixel 13 at (3, 2). The marker
lands at image position (3, 5), or (3.5, 5.5) µm in A. The image center
reads (5.5, 4.5) µm in A and (6.5, 4.5) µm in B. The viewport and ROI
inspector use the same calibration. The [original viewer guide](https://github.com/PureJsImage/PureJsImage-LabViewer/blob/5428296c0f515e517c26489a9cb0e713304ec051/docs/registered-scientific-measurements.md)
explains how the earlier prototype handled GSF coordinates.

All three consumers resolved the same installed entry. The packed test checked
cancellation, a swapped map, viewport drawing, undo, redo, saved limits,
renamed and changed IPR companions and verified ZIP reopening. The drawn
area gave 252 and 17 counts. Independent replay of the original control
checked the four indices, 704 and 44 counts, 12 patches and 16 positive labels.

The resize race was already present on `b3401833`. A quick change from
viewport A to B and back to A left the first tile marked as pending after
cancellation. Both requests could finish without a tile. [The fix](https://github.com/PureJsImage/PureJsImage-LabViewer/commit/253ff4e937486679aeae5b1b50e563e111f273c5)
allows a replacement immediately and ignores late completions.
The viewport reports readiness after it renders a tile. The HHV-6 scenario
failed twice in 12 local Firefox runs before the fix. Afterward, all 24
runs passed with retries disabled. The timing assertions are unchanged.

With 0.26.0, the Science entry grew by 807 gzip bytes
(257,160 to 257,967),
`imaging-worker-entry.js` by 216 (179,146 to 179,362), and `worker-entry.js`
by 196 (145,170 to 145,366). No pins or tracked lockfiles changed.

## Local review

The original review compared all three changes against the bases above. Dependencies, lockfiles
and package versions stayed the same. The only workflow edit sets the
companion revision in the corpus. Generated support surfaces come from the manifest.
The sensor readers stay behind optional imports. At that time, the local Science integration
used a temporary installation. The 0.28.0 integration uses the npm package directly.

| Minified entry, KiB | Main | Local |
| --- | ---: | ---: |
| Core initial and execution | 28.2 / 99.7 | 28.2 / 99.7 |
| Scientific and analysis | 265.4 / 304.5 | 265.5 / 304.5 |
| Existing measurements and BCF | 466.4 / 54.0 | 466.9 / 54.0 |
| Registered spectra and patches | absent | 285.0 |
| EDAX, MLA and Tofwerk | absent | 45.5 / 48.1 / 182.8 |

`npm run size` measures each entry separately. The new measurements entry
compresses to 87.9 KiB gzip. These sizes include shared code, so adding
them would overstate the cost of importing several together. With esbuild
tree shaking off, the installed Node and browser roots resolved 47 and 43
modules. Both JPEG and PNG resolved 38 and 35 modules respectively. None
of these graphs included a scientific reader, registered code, a CLI or an
external package. The old measurement and analysis entries did not load the
new readers. The browser catalog shortlists fibTOF only at its verified
512-byte HDF5 offset. Eiger stays within the original candidate limit.

Review caught a loss of precision in a thin landmark configuration, a
partial last cell that padded from the wrong sample, missing per-channel
markers and a stale physical boundary after editing a window. The regression
tests also cover conflicting BCF source identities, sample validity before
thresholding, saved read limits, source changes during execution, mask
membership outside the common footprint and deterministic fit diagnostics.
The independent verifier reconstructs the two content identities, compares
the pair ID, and checks the descriptors, array lengths and artifact list.
The library validates the complete project and patch plan hash.

The browser editor preserves the exact physical coordinates of untouched
rectangle edges and polygon vertices. In all three browsers, changing only
the height kept six detector centers and 1,089 counts. Dragging a checkpoint
at the edge of a 256 × 256 preview left its hidden neighbor untouched.
With a 1.1 pixel step, patch 15 owns (19.8, 19.8). With a 7 pixel step,
the last valid cell ends at the requested edge of 25. The selected particle
covers four detector centers and gives 344 and 28 counts.

A saved job cannot silently increase the user's read allowance.
After a preview exceeds the 16 MiB subset ceiling, the editor still offers
the result and original-source replay. The new non-smoke boundary test
passed in all three engines. Independent Python replay of the generated
control passed for all three browsers and the LabViewer export.

An empty horizontal intersection used to visit every row, even though
there were no detector centers to test. The public mask iterator now
exits after the cancellation check. A 20 × 67,108,864 procedural plane
returns no strips with a one-candidate limit. For the two-channel control,
a miss in either direction costs 24 bytes for the two spectrum buffers,
makes zero reads and leaves window totals unavailable.

### Independent install and replay

In a new directory containing spaces, install the output of
`npm pack --ignore-scripts --json` with `npm install --offline --ignore-scripts`.
We checked the [registration](measurement-registered.md), [EDAX](measurement-edax.md),
[MLA](measurement-mla-xpoints.md), [fibTOF](measurement-tofwerk.md),
[patch](measurement-patches.md) and [batch](measurement-cli.md#repeat-a-region-on-three-acquisitions)
commands and compiled the extracted TypeScript with strict NodeNext settings.

| File from `87484ecb` | SHA-256 |
| --- | --- |
| Local npm archive | `8629c984c4bbb5032ae2ef438336d820934ee22d65af14bbae913ad06771063a` |
| `registered-example.zip` | `5c149ac3f45b81d57a4d669504c4db880c7503e050885b3706022e4136709d18` |
| `registered-result.zip` | `e40753715827fa5160dba8d57d4d85423d8203d3bdfd9142b2e0f1b48f5f485f` |

The Astro preview served the same two downloads. Stop it with
`npm run docs:preview -- stop`. All three direct viewer consumers resolved
the packed archive in the local test and the interactive preview. The live
viewer ZIP matched the website result byte for byte. The CLI verified
the LabViewer ZIP contents against the originals. Independent Python
replay passed for A, B and 69-G from the CLI, A from LabViewer and A from
each browser. The controls, the refusal on stderr for C, all three browser
subsets and LabViewer original replay also passed with Node 22.21.1,
24.16.0 and 24.22.1.

Before the GSF correction, a clean archive of `e9c55108` installed 508
packages offline with both sibling checkouts absent. The public control
and all 93 built-site tests passed. The next commit, `13226d4a`, refreshed
three package size records. The library and site files were byte-identical
between those two builds.
