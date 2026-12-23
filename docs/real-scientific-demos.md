# Real scientific demos

Reproduce one measurement from an instrument file, see its source and try the same
operation on a local file. Keep generated examples for controlled comparisons.

## Starting points

| Repository | Base on main | Working branch |
| --- | --- | --- |
| PureJsImage | f83991d49e5a88ede623edeab7f0d4ecf0045f29 | [codex/real-scientific-demos](https://github.com/PureJsImage/PureJsImage/tree/codex/real-scientific-demos) |
| PureJsImage-corpus | 03dfd93767c9af2b0022bf9def5760f4f571562a | [codex/real-scientific-demos](https://github.com/PureJsImage/PureJsImage-corpus/tree/codex/real-scientific-demos) |
| PureJsImage-LabViewer | bcc542d18d255ea58454bbab0b78a8bb10b35832 | [codex/real-scientific-demos](https://github.com/PureJsImage/PureJsImage-LabViewer/tree/codex/real-scientific-demos) |

The library checkout and npm both report 0.28.0. The examples use the published
release. The [website](https://github.com/PureJsImage/PureJsImage/pull/110),
[corpus checks](https://github.com/PureJsImage/PureJsImage-corpus/pull/7)
and [LabViewer example](https://github.com/PureJsImage/PureJsImage-LabViewer/pull/2)
can be reviewed independently. The website builds without a sibling checkout
or a new release.

## Work list

- [x] M1 Record the scope and revisions.
- [x] M2–M3 Trace current defaults, controls, deep links, downloads, workers and tests.
- [x] M4–M5 Verify the first small real file in a browser, then five interactions across at least four families.
- [x] R1–R7 Check rights, metadata, credits, hashes and independent measurements. Regenerate the derivatives from pinned inputs and validate the external cases.
- [x] A–E Check the five main interactions below, including the full source workflows.
- [x] F1–F6 Check registration evidence and preserve the local Allende workflow and practice controls.
- [x] G1–G5 Review FITS, Raman, other spectral sources, native MIB and aligned acquisitions.
- [x] W1–W4 Check discovery, accessibility, state resets, errors, transfers and published recipes.
- [x] W5–W6 Review LabViewer and record three measured claims and a recommended first demo.
- [x] H1–H6 Check existing requests and prepare drafts outside the checkouts. The maintainer opened the three issues linked below.
- [x] V1–V2 Review the built site on desktop and phone, measure transfers and check test selection.
- [x] V3 Check the library, the corpus and the built site independently.
- [x] Repeat LabViewer checks for the raw height label and confirm the scope of saved project replay.
- [x] V4–V5 Prepare the three branches for independent review. Record the local checks, next decisions and limits here. Each pull request tracks its own hosted checks.

## Review follow-up

- [x] Check the full scan and detector in both directions and at the edges.
  Merlin evidence in Chrome now gives 12 × 12 scan positions and 256 × 256
  detector pixels in both directions. Before the fix it gave 11 × 11 and
  255 × 255. At (6, 6) the full detector gave 89,726 counts, matching an
  independent sum of the raw frame. A click still moves the cursor. The
  regular browser test drags back across two positions at the bottom right
  and checks the exported JSON. The full scan check stays local.
- [x] Bring the apple plot and band buttons next to the image on phones.
  At 390 pixels wide in Chrome they moved from 2,028 and 2,232 pixels down
  the page to 1,082 and 1,204. The image ends at 1,042. The five demo links
  now start at 279 pixels. The first sample card used to start at 1,951.
  At 1,366 pixels the image, chart, file picker and workbench kept their positions.
- [x] Check source credits on downloads. The Merlin map and diffraction PNGs
  show the authors, source DOI and full [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
  link. The evidence JSON uses the same URL. The nuclei header now names both
  authors and links to the source and license. The mask bytes are unchanged.
  Also checked the four raster PNGs, the Image 76 ZIP, the Leica LIF and
  Zarr exports, and the source notes in the MIB header, FITS, NRRD and ASDF files.
- [x] Verify the [corpus rerun](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50686586469/job/156407956760).
  All 93 browser checks passed, including the phone-width WebKit test for registered images.
- [x] Run `npm run check` and the 15 focused browser checks. All passed
  without browser retries. Inspect the apple and demo pages at 320, 390,
  700, 900, 901 and 1,366 pixels in Chromium, Firefox and WebKit.
  [PR #110 checks](https://github.com/PureJsImage/PureJsImage/pull/110/checks)
  track the hosted results for each push.

## Sample decisions

| Sample | Intended route | First action | State |
| --- | --- | --- | --- |
| HeLa GSF | /scientific/ | Compare two heights | Shipped on branch, 7.81 nm apart |
| Apple ENVI | /scientific/?sample=apple | Compare two spectra | Shipped on branch, band 0 at A is negative |
| Project007 LIF | /scientific/ome-zarr-writing/ | Convert and reopen a stack | Shipped on branch, 112 chunks |
| StarDist signal and mask | /scientific/patches/ | Check a nucleus across a seam | Shipped on branch, ID 14 spans four cores |
| StarDist foreground | /scientific/?sample=nuclei | Compare two classes | Shipped on branch, two classes |
| Kozlík SPD + SPC | /scientific/edax/ | Sum a detector window | Shipped on branch, compare two 8 × 8 regions |
| Apollo 79221 BCF | /scientific/eds/ | Inspect the image and aggregate | Shipped on branch, image and stored spectrum only |
| Jurassic BCF | /scientific/registered/ | Check for complete spatial spectra | Blocked, incomplete map and no checkpoints |
| Ti–Nb/TiC and silica EMD | /scientific/registered/ | Check acquisition geometry | Blocked, image axes reversed and no registered EMD replay |
| Allende 69-G | /scientific/registered/ | Run the local pair | External only, rights unresolved |
| Pillars of Creation | /scientific/?sample=eagle | Inspect a native FITS pixel | Shipped on branch, cropped primary image |
| Wood Raman | /scientific/raman/ | Compare peak windows | Retained real derivative and practice control |
| Ceria WDF | /scientific/raman/ | Verify a second ratio | External only, recipe on branch |
| Halsvuori ENVI | /scientific/ | Compare bands | Deferred, original header refused |
| Merlin MIB | /4d-stem/ | Check a diffraction pattern | Shipped on branch, processed 12 × 12 subset |

Start with the [explorer sources](../docs-astro/public/demo-data/scientific/SOURCES.md),
[registered measurements](registered-scientific-measurements.md) and
[local pair guide](measurement-registered.md).

## Open questions

- [Corpus #5](https://github.com/PureJsImage/PureJsImage-corpus/issues/5) seeks
  a redistributable microscope image and complete detector map with independently
  checked alignment. See the [registration decision](#registration-decision).
- [Corpus #6](https://github.com/PureJsImage/PureJsImage-corpus/issues/6) seeks
  a native Direct Electron DE5 acquisition and independent reference pixels.
  The Merlin sample exercises a different camera format.
- [PureJsImage #109](https://github.com/PureJsImage/PureJsImage/issues/109)
  tracks the reversed Velox image axes. The [manual check](#repeat-the-velox-check)
  reproduces the problem on a rectangular image in 0.28.0. See the
  [corrected coordinates](inspect-preview-scan.md#velox-image-coordinates).

## Three examples to try

Start with the cell. Both heights appear above the image
and moving one pin changes the result immediately. Use Node.js 26.15.0,
run `npm ci` and `npm run docs:build`, then serve the branch locally.

```sh
npm run docs:preview -- --host 127.0.0.1 --port 4399
```

| Action | Source | Result and limit |
| --- | --- | --- |
| [Compare two heights](http://127.0.0.1:4399/scientific/?sample=hela) | [Marxer et al.](https://doi.org/10.5281/zenodo.15789575) | (144,81) is 7.81 nm higher than (81,144). Both are heights on a section, with no baseline removed. |
| [Reassemble a nucleus](http://127.0.0.1:4399/scientific/patches/#image76) | [Jukkala and Jacquemet](https://doi.org/10.5281/zenodo.7949940) | Label 14 crosses four cores. All 525 pixels survive. This checks the supplied mask and patch geometry. It measures no model performance. |
| [Change the energy window](http://127.0.0.1:4399/scientific/edax/#alloy) | [Kozlík](https://doi.org/10.5281/zenodo.13834660) | The same boxes give 3,828 vs 1,291 counts in bins [207,228) and 149 vs 828 in [435,465). These are raw detector counts without image registration. |

## Before the changes

Chromium opened the local static build in a fresh context per page. Counts below
are uncompressed initial data requests only. They exclude HTML, code, fonts,
icons and optional downloads.

| Page | First action at the base revision | Sample bytes | Limitation |
| --- | --- | ---: | --- |
| /scientific/ | Shade a synthetic mound | 49,404 | Switching to ENVI or FITS required another click. Only synthetic examples were built in. MRC and CBF required local files. |
| /scientific/ome-zarr-writing/ | Plan a synthetic LIF conversion | 2,419 | No measured stack |
| /scientific/patches/ | Read the guide and follow /scientific/registered/#patches | 0 | Only a synthetic pair there |
| /scientific/registered/ | Compare generated images, try #alignment or #patches | 39,550 | Real Allende pair requires local files |
| /scientific/edax/ | Read the Allende instructions | 0 | No live map |
| /scientific/eds/ | Compare synthetic BCF cases | 111,432 | No real instrument image |
| /scientific/raman/ | Compare real wood Raman peaks and try the synthetic standard | 2,219,716 | Keep the wood derivative and the small replay |
| /4d-stem/ | Scan generated MIB patterns | 0 | Data created in the worker |
| /demo/ | Choose a public sample or a local file | 0 | Several microscope cards require a separate download and drop |

The [explorer](../docs-astro/src/scripts/scientific-explorer.ts) transfers paired
inputs to one worker per open. [Practice files](../scripts/generate-scientific-demo-data.ts)
are static. The [v1 route](../docs-astro/src/pages/measurements/v1/%5Bsample%5D.ts)
combines [measurement](../scripts/measurement-site-samples.ts) and
[registered](../scripts/registered-site-samples.ts) examples. Keep those checksums
and the [wood recipe](../scripts/wood-raman-sample.ts) intact. The
[site tests](../browser-tests/site/) check those downloads and browser replays.
Use separate licensed inputs under [demo-data](../docs-astro/public/demo-data/scientific/).

## Initial downloads on the branch

The same Chrome check on a standalone build requested only these data files.
Sizes count response bodies before HTTP compression. The LIF and MIB files
use gzip containers. No page fetched the research archives.

| Page | Initial science data in bytes | Other choices |
| --- | ---: | --- |
| /scientific/ | 360,324 | The ENVI tab loads 1,967,071 for the apple. FITS loads 1,232,640. Manual nuclei use 66,031. |
| /scientific/ome-zarr-writing/ | 1,525,551 | `?sample=practice` keeps the six-chunk LIF example. |
| /scientific/patches/ | 1,330,403 | A local TIFF pair or the registered practice example |
| /scientific/registered/ | 39,550 | Unchanged generated pair and local workflow |
| /scientific/edax/ | 373,412 | Choose local SPD and SPC for all 51,200 spectra. |
| /scientific/eds/ | 540,115 | Includes the 111,432 bytes of practice files. `#workbench` skips the Apollo extract. |
| /scientific/raman/ | 2,219,716 | Unchanged wood and practice WDF |
| /4d-stem/ | 1,581,944 | `?sample=practice` generates patterns locally. |
| /demo/ | 20,074 | Five rendered thumbnails. The actual data load after a click. |

## LabViewer

The [Science example](https://github.com/PureJsImage/PureJsImage-LabViewer/blob/1dff1a4e382148a0c0e6fd9e239bf6cda7307264/apps/science/public/examples/real/README.md#hela-cell-section-topography)
uses the same GSF and a 32,369-byte grayscale preview. Search for **topography**
in Examples. In Analysis choose the AFM/SPM surface workspace and use the whole
plane with correction set to **None**. Plan and run it to get Rz = 141.6 nm.
The result now says “raw surface” with correction off. The generated tilted
surface still says “leveled surface” with first-order plane leveling. Both
labels passed in Chromium, Firefox and WebKit.
The existing 0.28.0 install suffices. No package or lockfile change is needed.

Saving and reopening a project restores the image. The previous Science
version and this branch both omit the region when replaying the AFM graph.
Dismiss the replay notice and repeat the steps above. The whole-plane run
again gave Rq = 6.230 nm, Ra = 4.332 nm and Rz = 141.6 nm. A separate viewer
change would need to save and restore the exact region used for each graph.
Assuming the whole plane could silently change a smaller measurement.

## Local verification

- `npm run check` passed on Node.js 26.15.0 with 7,889 tests and three skips.
  All 105 measurement site checks and 243 affected browser checks passed
  across Chromium, Firefox and WebKit.
- The corpus passed validation, index generation and checks on Node.js 22
  and 26 with 99 tests. The separate Python run passed 65 tests. Regenerating
  the index left no changes.
- LabViewer passed `corepack pnpm check` on Node.js 24.16.0. It ran 651
  tests with three skips, 36 type checks, 19 builds, 26 quick browser tests,
  the bundle check and three packaging dry runs. Both surface examples also
  passed in all three browsers. A follow-up checked all three HeLa search
  results and the Linux screenshot against the current empty workspace.
  The [viewer review](https://github.com/PureJsImage/PureJsImage-LabViewer/pull/2)
  records the comparison with main.
- The new data and preview files total 9,192,561 bytes. After replacing the
  old 400,533-byte image, the increase is 8,792,028 bytes. Including public
  text, the increase is 8,825,121 bytes. The largest file is 1,966,080 bytes.
  The npm dry run listed 1,883 files, 3,459,717 bytes packed, and no demo data.
- The existing CI selection treats the mixed site, test and script changes
  as a full run. There are eight more unit tests, four more measurement
  scenarios and one more explorer scenario. Running all five scenarios in
  three browsers adds 15 executions. No CI job downloads a research archive.
- A standalone archive built 240 pages with an offline dependency install.
  The 28 changed public files matched Git over HTTP. All 28 files in the
  [measurement manifest](http://127.0.0.1:4399/measurements/v1/manifest.json)
  matched their existing sizes and SHA-256 digests.
- Seven [source pages](http://127.0.0.1:4399/demo-data/scientific/) render the
  same Markdown that accompanies the data. All seven Markdown downloads matched
  the originals in Chromium, Firefox and WebKit. The 45 local links worked.
- The cell controls used to move the conversion link during a slow open.
  With a delayed GSF response, its vertical position now stays fixed at all
  seven tested widths from 320 to 1,440 pixels in each browser. The conversion
  test follows **Convert a Leica stack** once the two heights appear.
- Starting with only the source notes in the output directory, the
  [rebuild scripts](../scripts/real-demos/) reproduced all 19 data and preview
  files under `demo-data/scientific` byte for byte from cached inputs and a
  local preview. Run `patches.ts` before `rasters.ts`
  to derive the two classes from the original label plane. Run `previews.ts`
  last against the built site. Each source note identifies its pinned input.
- With an empty cache, `rasters.ts` downloaded just the HeLa member range and
  the two apple files from Zenodo. All five outputs matched on the first run
  and again with network access disabled. Use a local cache that supports
  hard links. The 12 download and cache tests passed on Node.js 22, 24 and 26.
  The script verifies each download in a private directory before linking the file
  into the cache. If another run got there first, it checks the size and SHA-256
  of that file and leaves it in place.
- A clean npm 0.28.0 consumer passed all 116 Node.js documentation examples.
  Desktop and phone checks covered the five sample cards, local files, keyboard
  and touch input, interrupted loads, a failed integrity check, retry, and PNG
  output. Exported PNGs carried the sample credit only for demo inputs.
- On the full local alloy pair, shifting a 255 × 200 selection one column
  used to read almost 56 million counts. The demo now subtracts the excluded
  column from sums computed while reading the SPD. Every bin matched a separate
  byte read. In three Chrome runs of nine moves each, median key handling
  fell from 67–70 ms to 0.9 ms. An 8 × 8 move took about 0.7 ms either way.
  Three isolated Node runs per version peaked at 267–269 MiB before and
  267–268 MiB after. The demo retains four bytes per pixel for the all-bin
  view. This comparison covers this file and interaction only.
- The HeLa ZIP range includes a 139-byte header and 246,922 compressed bytes.
  The exact range stops before the next member. The GSF declares metres.
  Direct float32 reads give a 141.5967 nm span. Chrome rendered the 300 × 300 grid.
- The apple pair matches the corpus hashes. Its smallest sample is negative.
  At (51,19), band 0 is −0.00054830592. The order of the two pins reverses
  between bands 32 and 70. The ENVI header gives channel centers without a unit.
- The [Eagle cutout](../docs-astro/public/demo-data/scientific/eagle/SOURCES.md)
  matched all 307,200 source samples in Astropy. The source pixels (871,728)
  and (728,871) read 121.86143 and 55.28722. Use the original for sky coordinates.
- The [Apollo image and aggregate](../docs-astro/public/demo-data/scientific/lunar/SOURCES.md)
  give 13,040 counts in bins [410,430) out of 126,948 stored counts. The
  measurement applies to the aggregate only.
- NumPy and Zarr checked all 7,340,032 Leica samples. Channel 1, Z=3 at
  (256,256) starts with 85, 57, 98, 117. The metadata preflight still needs a
  deliberate report-mode choice. The alloy check matched every stored bin
  over the full field. The TIFF reconstruction retained all 209 IDs.
- Chrome, Firefox and WebKit wrote identical Leica ZIPs. Each reopened
  browser view checked one plane (262,144 samples). The independent check
  covered the entire series. Four metadata fields move to the sidecar and
  one is dropped. See the [conversion guide](measurement-conversion.md).
- The [Merlin scan](../docs-astro/public/demo-data/scientific/merlin/SOURCES.md)
  matched NumPy and RosettaSciIO for all 9,437,184 detector samples.
  At (6,6) the outer ring gives 6,460 counts and the disk gives 19,085.
- Keep Allende external. The Illinois citation instructions do not establish
  permission to redistribute the source image and map. The local 0.28.0
  workflow reproduced 94,393 counts across 313 detector pixels.
- The [corpus collection](https://github.com/PureJsImage/PureJsImage-corpus/blob/codex/real-scientific-demos/catalog/collections/real-scientific-demos.json)
  added six external cases and no vendored bytes. Python, npm and the local reader
  agreed on all eight cases. The full and registered comparisons passed 29 and
  16 cases respectively. The site serves its own checked inputs.
- The [ceria recipe](measurement-raman.md#compare-a-ceria-map) reproduced 2,601
  valid ratios and 655,452 embedded sample bytes. The maximum at (24,10) shares
  its location with two companion maps. They use different calculations.
  The WDF contains a local path and third-party scripts. Keep the file external.
- [Halsvuori](https://doi.org/10.5281/zenodo.12544151) archive 025 passed all
  24 member CRCs. Its header says `file type = ENVI`, which 0.28.0 refuses.
  A test with an ENVI Standard header reproduced 131,072 values, but eight
  bands looked similar. Keep the native apple instead. The deposit requests
  [the IGARSS paper](https://doi.org/10.1109/IGARSS53475.2024.10640641).

## Registration decision

Keep the generated reflected and shifted grids. They have a known answer.
Matching dimensions and an aggregate spectrum do not show which image
position corresponds to a detector pixel. Keep [Allende](measurement-edax.md)
local with the existing manual fit. Three held-out checkpoints gave 4.7083
detector pixels RMS. Physical alignment remains unverified.

| Candidate | Evidence | Decision |
| --- | --- | --- |
| [Apollo](https://doi.org/10.5281/zenodo.8403583) | S3 lacks 114,485 coordinates. In S4, x=400, y=208, 64 × 64 contains 39,774 events including 6,853 in bins [410,430). | Show S3 image and recorded aggregate only. S4 has 147,877 missing positions overall. |
| [Jurassic fossil](https://doi.org/10.5061/dryad.sr34t33) | Fig-4-B-E-G, x=208, y=448, 64 × 64 contains 40,228 events including 4,578 in [455,475). | The full map has multiple indexes and 602 missing positions. Neither dense crop has independent alignment checkpoints. |
| [Ti–Nb/TiC](https://doi.org/10.5281/zenodo.18155452) | Four detector histograms matched all 4,096 bins over 77 frames. The scan spans 467 × 420 and the image opens as 420 × 467. | The image axes are reversed. Corrections in frames 1–75 differ between the image and stream metadata. |
| [Silica control](https://doi.org/10.5281/zenodo.11099398) | Both grids are 400 × 400, 55 frames. HAADF (144,81) reads 4,682 instead of 4,664. The first and last images drift by roughly 20 × 15 pixels. | The square shape hides the axis problem. EMD lacks the registered session and replay route. |

The BCF crop checks used independent event decoding and RosettaSciIO at
every position. They say nothing about support for opening those maps with
the native spatial reader. The full-file guards remain in force. Further BCFs
from [Husremovic](https://zenodo.org/records/13821437) and
[Steurer](https://zenodo.org/records/12799207) needed multiple index blocks.
Maps from [Nurak](https://zenodo.org/records/23213891),
[Jiang](https://zenodo.org/records/7530292) and
[Harrison](https://zenodo.org/records/19472886) exceeded 16 MiB.

For a new pair, obtain a documented transform or landmarks plus independent
checkpoints and one region sum. Check the residuals, overlap and detector
membership before testing registration, export and replay. Do not substitute
a count-derived image for the microscope image or fill missing spectra with zeros.

### Repeat the Velox check

Afonso, Veselý, Minárik and Knapek, [Ti–Nb/TiC data](https://zenodo.org/records/18155452),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). In the Fig. 8 and 9
archive extract `0049 - Ti42Nb05c 180 kx HAADF-BF.emd`. Its SHA-256 is
`1b56287875befc9400da37bfb4c4122d7c945d511bf0fd4281bb936d3c1e4c25`.
Run `node scripts/real-demos/velox-points.ts /path/to/file.emd` after building.
In 0.28.0 HAADF frame 0, (144,81) returned 24,757 and (81,144) returned 27,419.
HDF5 `/Data/Image/d942b70566854ee898a16c2cb3fb3ab9/Data` indexed as
`[y,x,frame]`, RosettaSciIO 0.16 and the corrected reader give 27,419 and 24,757. The 512² scan
specifies x=[12,479) and y=[45,465).

The native energy axis is −250 + 5i eV. Summing [4350,4650) and [2070,2280)
eV gives 2,336,008 and 1,201,602 events. Grouping x=[0,464), y=[0,416)
in 8 × 8 blocks and bins [50,1330) in tens produced 52 × 58 × 128 uint16
values, 5,649,996 events and a maximum of 403. Little-endian Y,X,E SHA-256
`282f3411492f9f418b159fac23da8eb17893d35eb7ec50a16409df7dfa3b83f5`.
Each group spans ten nominal centers from 50j through 50j + 45 eV.
The narrower [2070,2280) window cannot be recovered from those groups.
