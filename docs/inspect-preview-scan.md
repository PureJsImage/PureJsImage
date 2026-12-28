# Inspect, preview and scan images and scientific datasets

Milestones 10 to 12 shipped in 0.29.0. The [roadmap](../ROADMAP.md#integrations) lists the separate Lab Viewer check.

## Quick Answer

Run `npx purejsimage inspect FILE` and look at `can`. It lists up to six commands for the file or gives a reason an operation cannot run. This field needs version 0.32.0 or newer.

For example, a PDF with stored words offers `text` and `tables`. A scan offers `text --words tesseract`, which needs Tesseract. A folder offers `scan` and `copies`. On a calibrated map, replace the four example windows before you use a [peak ratio](measurement-raman.md). Run `npx purejsimage blocks NAME` for the parameters of an image step or `npx purejsimage run --help` for measurements.

The CLI quotes local paths for a POSIX shell. It uses `INPUT` for URLs. The existing `next` examples still use `INPUT`, and each dataset still lists its own `operations`. Use a new file name if `samples.npy` already exists.

In Node.js and browsers, `inspect(file)` gives you arguments you can use directly. This keeps paths out of `can` and lets you reuse the same bytes. Check for `reason` before using an entry. Pass its `options` to `openView`, `readPoint` or `extract`, its `program` to `run`, or its edited `request` to a measurement session. For example, with `inspect` and `run` imported from `purejsimage`, you can read the first row like this.

```ts
const { can } = await inspect(file)
for (const entry of can ?? []) {
  if (entry.name === 'statistics') {
    const table = await run(file, entry.program).table()
    console.log(table.row(0))
  }
}
```

## Project history

Milestones 10, 11 and 12 build on [registered scientific measurements](registered-scientific-measurements.md).
The goal is to open an unfamiliar file, explain what can be read, make a preview
and reproduce an exact native selection from JavaScript or the CLI. A missing
companion, uncertain calibration or unsupported interpretation needs a clear reason.

## Status

The original file now passes the plane and series checks for
[#109](https://github.com/PureJsImage/PureJsImage/issues/109).
Inspection, previews and native export share the same selection.
Collection scans, checkpoint recovery, the website, independent numerical
checks and the Science handoff pass locally. Start with the
[packed example](image-inspector.md#install) and compare
the apple band in all three consumers. Review and CI results belong on
the three linked pull requests. Version 0.29.0 has the new exports and
commands, and the examples install it from npm. Update the Lab pin and
lockfile separately after the same examples pass. No current build
depends on that step.

All three projects use `codex/inspect-preview-scan` from their own `main`.

| Project | Starting revision | Scope |
| --- | --- | --- |
| PureJsImage | `6ce9b5eda5daf73b0de0b189a8ee6e6a2efcadc8` | Library, CLI, website and this checklist |
| PureJsImage-corpus | `54e2e380781e398ed9c01d2d9c93ce9ed826d935` | Independent measurements and comparisons |
| PureJsImage-LabViewer | `5270e37b1c77bd065c159a436c0dc4bcde24a12e` | Inventory review in Science |

## Workflows

| Input | Inspect | Preview | Native result |
| --- | --- | --- | --- |
| Photo | Dimensions and orientation | Bounded thumbnail | Original stays intact |
| Surface or stack | Ordered axes and calibration | Selected plane or sheet | Point or numeric crop |
| Companion files | Members and missing roles | Chosen band | Stored sample |
| Directory | Logical groups and evidence | Optional thumbnails | Reusable inventory |

```sh
purejsimage inspect old-faithful.jpg
purejsimage inspect --input hela-z.gsf
purejsimage inspect --reader gsf --input hela-z.gsf
purejsimage inspect --reader wdf --input raman.wdf
purejsimage preview hela-z.gsf --output surface.png
purejsimage preview acquisition.ome.tif --output planes.png --contact-sheet
purejsimage scan ./experiment --output inventory.json
purejsimage scan ./experiment --output inventory.json --contact-sheet overview.png --resume
```

Running both scan commands in sequence should reuse matching work and add the
missing overview. Keep the website examples on the same portable API.

## Evidence

- Initial inspection found all three feature branches merged upstream.
  The viewer work uses a separate worktree to preserve an unrelated local edit.
- [Issue #109](https://github.com/PureJsImage/PureJsImage/issues/109) is open.
  It reports reversed axes on one real HAADF image and has no comments at baseline.
- The local review covers all projects before the first push. Keep dataset
  downloads, private information, test logs and generated comparison output local.
  No release, merge, version bump, tag, deployment or new dependency is part of this work.

### Starting measurements

On Node 26.15.0, ten focused fast files passed 100 tests in 12.74 s
with three workers. The full PR changes shared code and public exports,
so expect the full CI selection, including browser checks and both test tiers.
No new CI jobs are needed.

The installed 0.28.0 CLI and a clean archive of the starting revision both
rejected positional JPEG, reader-free GSF and explicit GSF with exit 1.
Explicit WDF opened in 0.10–0.11 s. A 2,048-byte prefix (920 bytes for WDF),
candidate imports and the scientific registry opened all three. Observed
calls and bytes returned by the supplied in-memory source include repeats.

| File | Candidates | Reads | Bytes | Result |
| --- | ---: | ---: | ---: | --- |
| Old Faithful | 3 | 10 | 133,185 | 1,680 × 1,120 |
| HeLa | 1 | 3 | 362,398 | 300 × 300, a further 262,144 bytes for one point |
| Raman | 1 | 19 | 1,768 | 3 × 2 × 4 |

A separate ordinary JPEG thumbnail at width 480 and quality 82 took
90 ms in Node, with two reads totaling 340,598 bytes. A minified browser
worker with the ordinary browser entry and JPEG codec measured 232,320 bytes
(84,110 gzip) with no scientific, geo or CLI modules. Five new workers on
the same Chrome page had median startup 17.8 ms and thumbnail time 86.1 ms.
Each output was 35,236 bytes. These single-machine observations are not CI thresholds.

### Repeat measurements

The same browser worker still used 232,320 bytes (84,110 gzip). Its median
startup was 17.2 ms and thumbnail time was 86.6 ms. Node took 88 ms. Output
size and read counts stayed the same. The direct scientific registry
exercise still used 133,185 bytes for JPEG and 1,768 bytes for WDF. GSF
fell to 4,122 bytes in three requests and one more four-byte read for a
height. The new inspector can reuse its prefix, as shown below.

Each row used `openInspection` in a fresh Node process with the installed
archive. A file-backed source recorded calls, bytes returned and the union
of byte ranges for each operation. The logical counts in the API agreed
with the measured source requests. The OS may cache file reads. These
numbers do not measure traffic to the disk. Peak RSS includes the Node
runtime, import tracing and all operations in that row.

| Input and output | Inspect reads / bytes | Preview reads / bytes | Distinct preview bytes | Peak RSS (KiB) |
| --- | ---: | ---: | ---: | ---: |
| 1,680 × 1,120 JPEG to 480 × 320 | 2 / 67,584 | 2 / 340,598 | 340,598 | 94,712 |
| 6,000 × 4,000 JPEG to 480 × 320 | 9 / 67,668 | 66 / 17,082,697 | 17,082,697 | 125,692 |
| HeLa to 300 × 300 | 1 / 2,048 | 20 / 720,000 | 360,000 | 94,184 |
| Ti dataset 4, frame 0 to 467 × 420 | 552 / 28,707,360 | 2 / 784,560 | 392,280 | 176,284 |

The JPEG metadata ranges covered 65,538 distinct bytes each. The scalar
rows include a point read before preview, outside the preview counts.
The Ti point took four reads totaling 404,568 bytes. The percentile range
and the rendering pass each read the plane. The fixed-range test below
started with a fresh source. The initial photo path loaded JPEG, FLIR
and MIRAX candidates. The follow-up keeps the radiometric check and skips
the whole-slide candidate on a clear JPEG. Node loaded GSF for the surface
and NCEM and Velox for Ti. The ordinary worker had no discovery imports.
The unpacked package grew from 15,108,147 to 15,309,900 bytes.

After eight warmup sessions, two batches of 100 sessions alternated JPEG
and HeLa, cancelling half the previews and closing every session. Each
batch ended with 21 file descriptors, the same as after warmup. With
explicit GC after each batch, ArrayBuffer storage was 482,021 bytes both
times. Process peak RSS reached 130 MiB.

### Velox image coordinates

[Afonso et al.](https://zenodo.org/records/18155452) supply the 260,558,908-byte
Ti acquisition in F01. The member digest matched. h5py 3.16.0 and RosettaSciIO
0.16.0 agreed on all 77 HAADF frames. The 0.28.0 reader returned 420 × 467
and reversed the two F02 values. On the same bytes the local archive gave
467 × 420 and 27,419 and 24,757 respectively, through both plane and series
reads. Frame 1 gave 27,574 and 24,646. The last sample of frame 76 was
22,597. The 3 × 2 crop at (143,81) started with 27,632 on frame 0 and
27,592 on frame 76. All four streams retained 467 × 420 points.

The [asymmetric test](../tests/velox-emd-reader.test.ts) failed on the
previous reader. It exercises reversed display axes, different X and Y steps,
the edge column and fixed indices. The corrected reader passed 67 focused
tests including NCEM and generic HDF5, `npm run fixtures:velox-emd` (three
images and three detector files) and both Velox Chromium compatibility tests.
The TEM, FFT and DPC expectations now use direct HDF5 [row, column, frame]
indices. Recheck saved image coordinates, crops and transforms from 0.28.0
and earlier. Equal dimensions alone cannot establish physical registration.

The corpus correction at `0b5236a` passed all nine `velox-coordinates`
checks with the built library, the offline verifier and the independent Python
oracles. A fresh HTTP 206 download at archive offset 41,737,203 fetched
76,346,777 compressed bytes and matched the full member hash after extraction.
The corpus retains the earlier comparison records.

### Independent acquisitions

A [glacier flight](https://doi.org/10.5281/zenodo.7692542) exposed a FLIR
Vue Pro R camera directory with version 101. The regression failed before
the reader change. Both images are 640 × 512. Pillow isolated the FLIR APP1
segments. NumPy read 2,811 detector counts at (414,151) and 2,873 at
(151,414) from the little-endian plane at offset 544. The reader needed
one two-byte read after inspection. Both datasets produced 160 × 128
previews. The version 102 test still refuses the file. Six FLIR browser
checks passed. No temperature or registration is inferred.

The May 21, 2024 KDMX NEXRAD volume has a 52-byte version 3 block.
The new regression failed before the fix. The common fields match
[NOAA Table XVII-E](https://www.roc.noaa.gov/public-documents/icds/2620002W.pdf#page=95).
Python bz2 and direct big-endian message reads found 720 rays by 1,832
gates, with raw code 114 at gate 46, ray 118. The CLI agreed on the value
and 13,625 m range. Its explicit `--axes range,azimuth` preview measured
128 × 50. Three browser checks passed. The older 44-byte records still work.

The [Keysight MI images](https://doi.org/10.5281/zenodo.60434) omit
lateral extent and scan direction. The compact 16-bit and 32-bit tests
failed on the old reader. For images 7, 9 and 12, NumPy read signed
little-endian words. Reversing rows from the first buffer matched the
author's previews with correlation above 0.999 after subtracting a
Gaussian blur (sigma 8). SurfaceTopography needs the absent extents.
With temporary extent and direction fields it agreed on height. This
does not establish lateral scale. The CLI and all three browser engines
agreed on 0.8084807832126679, −0.808838229962532 and 0.19217987060546876 µm
at (144,81) respectively. The displayed coordinates remain indices.

The corpus review in `docs/inspection.md` adds one Ti stack, seven other
acquisitions across six families, one geoid model and three evidence images.
The 745 cases include 667 numerical cases. Families with only one numerical
case fell from 57 to 50. Fixture storage in Git stayed at 2,965,063 bytes.
The full local comparison passed 744 with the same unsupported GDAL GSC
control as before. Nothing was missing. The 12 offline controls produced
16 groups, nine thumbnails and seven exact native arrays. For the optional
EXIF 6 photograph, Pillow measured 1.127 mean absolute RGB error (p99 7).
The 29 measurements, 16 registered cases and 15 export experiments passed.
Those experiments caught a CLI exit status regression for missing alignment.
Registered inspection again exits 0 when it describes that condition.

Run in the corpus checkout with the pinned Python tools, a populated
cache and this library built in a sibling directory.

```sh
npm run check
npm run corpus -- sync --collection inspection-smoke --offline
.cache/oracles/bin/python -B oracles/check_inspection.py --cli ../PureJsImage/dist/analysis/measurements/cli.js
npm run report:purejsimage -- --library ../PureJsImage --collection inspection-acquisitions --offline
npm run check:measurements -- --library ../PureJsImage --full --registered
```

### Inspection

Use `import { inspect } from 'purejsimage/inspect'` and
`await inspect('hela-z.gsf')`. In a browser use the same import and
`await inspect(file, { companions: otherFiles })`. No file is uploaded.
The general inspector shares the 2,048-byte prefix across candidate probes
and uses the existing scientific registry, image metadata and geo readers.
The geo loader list comes from all 36 registered descriptors.

A fresh install of the local archive passed all four inspection commands
above. The automatic JPEG and GSF paths used 67,584 and 2,048 bytes
respectively. Automatic WDF used 920 bytes. Opening the real Ti data
required 552 reads and 28,707,360 bytes, covering 28,595,816 distinct bytes
across 13 datasets. Inspection now allows 64 MiB of metadata reads. The legacy
measurement profile keeps its 16 MiB default. An explicit `--reader wdf
--input` still returns the measurement envelope.

The [inspection tests](../tests/inspect.test.ts) cover shared containers,
metadata privacy, conflicts, abort, missing inputs and an opt-in refusal.
A local check also distinguished Micro-Manager, ScanImage, FLIR, Imaris and
NCEM, and opened the IDR0062 OME-Zarr directory. The rotated GeoTIFF
fixture reported EPSG 32618. The plain TIFF supplied no CRS. The 1.9 MB
Aperio region needed 4,825 bytes of metadata reads. A separate run of
five focused files including the legacy CLI passed 78 tests.

### Preview and native samples

The HAADF dataset in F02 has index 4. Index 0 has the same dimensions and
a different signal. `extract ti.emd --dataset 4 --frame 0 --point 144,81`
and the reversed point returned 27,419 and 24,757. NumPy matched all six
values of the frame 76 export against h5py. With `--range 0,50000 --palette
grayscale`, Pillow read the 467 × 420 preview. All three channels of every
pixel matched the rounded, clamped HDF5 values scaled by 255 / 50,000.
The frame took four additional reads totaling 404,568 bytes.

The real [HeLa surface](../docs-astro/public/demo-data/scientific/SOURCES.md)
gave 1.3661323237101897e-6 and 1.3583223790192278e-6 m. Independent
little-endian float32 reads gave the same +7.809944690961856 nm difference.
Each point took four bytes beyond inspection. NumPy matched the 3 × 2
export at (143,81). Changing palettes does not change the stored values.
The [apple extract](../docs-astro/public/demo-data/scientific/SOURCES.md)
at band 78, X=8, Y=12 gave 3.9739084243774414. NumPy agreed. The header
lists 793.3 for the band and does not declare a wavelength unit.

The [Leica extract](../docs-astro/public/demo-data/scientific/leica/SOURCES.md)
at channel 1 and (256,256) gave 41 and 85 at Z=2 and Z=3. A four-cell
sheet for Z=0,2,4,6 used 2,097,152 bytes in 128 reads. Each panel has
its own range unless the caller supplies one. The fixed-band Raman browser
test used the installed archive and returned 25 at shift 575, X=1, Y=1.
Both packed-browser and scientific-value Chromium tests passed.

The two-file OME-TIFF fixture exposed a separate coordinate error. TIFF
decoded the requested pixels but OME-TIFF returned block offsets from the
crop, which failed an off-origin native read. The reader now adds the crop
origin for both single and combined planes. At (1,1), tifffile and the
inspector read 4 in the primary and 104 in the companion. The second
plane's bottom row exported as [103, 104]. Both new checks failed before
the fix. All 146 inspector and TIFF tests in three files then passed.

The original baseline 6,000 × 4,000 Old Faithful JPEG used 66 execution reads
and 17,082,697 bytes. Width 480 gave 480 × 320 and 34,854 bytes at quality 82.
Pillow decoded that output and a 1,200 × 1,800 orientation-6 case. Mean
absolute channel differences from independently oriented box thumbnails
were 3.82 and 3.97 out of 255. A transparent 1 × 1 PNG retained zero alpha
as PNG and gave white as JPEG.

### Directory, recovery and repeated selection

Repeated interactive reads use `openInspection` with one fixed set of
inputs. A session rejects overlapping requests, resets the read budget for
each selection and must close on replacement. In Chrome on the local dev
site, the 249 MiB Ti file took 6.93 s to inspect. Selecting dataset 4 went
from 19.92 s to 336 ms and switching to frame 0 from 13.36 s to 194 ms.
The two point changes went from 6.82 s each to 33 and 31 ms. These are
single Playwright interactions including UI overhead. Both versions gave
27,419 and 24,757. No local file was sent to a server.

From this checkout, create an empty working directory and assemble a
[local selection](../scripts/create-inspection-demo.ts). The script checks
the sample digests. It writes only to a new folder outside the checkout.

```sh
work=$(mktemp -d)
npm run demo:inspect -- "$work/experiment"
# Use the locally installed CLI or this checkout after npm run build.
cli="$PWD/dist/analysis/measurements/cli.js"
cd "$work"
node "$cli" scan experiment --output inventory.json
node "$cli" scan experiment --output inventory.json --contact-sheet overview.png --resume
node "$cli" scan experiment --output inventory.json --contact-sheet overview.png --thumbnails --like controls/a.gsf --point 2,1 --resume
```

| Selection | Physical files | Groups | Outcome |
| --- | ---: | ---: | --- |
| [Old Faithful](../docs-astro/public/demo-data/old-faithful.md) and an extensionless copy | 2 | 2 | Same JPEG dimensions |
| [HeLa and apple](../docs-astro/public/demo-data/scientific/SOURCES.md), including a second header alone | 4 | 3 | Surface, complete cube, missing binary |
| [Leica stack](../docs-astro/public/demo-data/scientific/leica/SOURCES.md) and [Eagle FITS](../docs-astro/public/demo-data/scientific/eagle/SOURCES.md) | 2 | 2 | Middle Z and channel, FITS image |
| Synthetic imzML pair, PNG and world file, OME-Zarr | 10 | 3 | Matching UUID, affine, 3 planes |
| Synthetic GSF controls | 3 | 3 | 5 V and 15 V at (2,1), different spacing skipped |
| Truncated GSF and a text note | 2 | 2 | Malformed and unsupported |

All 23 files have content digests. There are 15 groups and 13 reported
datasets, including one header-only description. The second command reused
12 open inspections and wrote a 648 × 648 sheet with 12 previews and three
red crosses. Each product records its primary, zero-based cell and selected
indices. Display ranges are independent. Small inputs use nearest-neighbor
enlargement on the sheet. The batch point command reads fresh descriptors.
Only matching scalar grids with linear calibrated axes and units qualify.

[Scan tests](../tests/scan.test.ts) interrupted a four-group run after one
thumbnail. Resume preserved its inode. A changed payload and a changed
header each left three reusable thumbnails. Deleting a thumbnail rebuilt
one. Changing width rebuilt four. Edited, linked and moved outputs were
refused. A change during the run prevented the report from being written.
The same tests checked a real pinned [IDR0001](../tests/fixtures/scientific-ome-zarr/README.md)
store as one eight-file group and reopened the coarse level.

Node walks one directory at a time, down to 16 levels, at most 16,384
directory entries and 8,192 files. It skips links, special files and dot
names apart from Zarr metadata. A 16 MiB cap applies to the inventory.
Names are relative, NFC-normalized and sorted by code unit. Differences
use the first open single dataset from the same reader as a reference.
A difference alone says nothing about physical alignment.

Place outputs in a separate existing folder. Keep the hidden checkpoint
beside the report. The regular scan hashes files up to 32 MiB with a 256 MiB
total budget. Use `--strict` to hash all selected bytes within the identity
limit (512 MiB by default). Unhashed dependencies always require fresh work.
Reuse checks membership, content, options, implementation and output hashes.
No request loads a remote resource. A mixed scan exits 0 and includes
individual issues. Fatal failures exit 1. Cancellation exits 130.

A local Node 26 run copied the 112-byte control into 64 directories of
64 files each. It read 4,096 groups in 1.71 s. Linux process RSS peaked at
141 MiB from 94 MiB after setup. Sampling every 5 ms saw up to 19 descriptors
including the process streams, from 18 initially. Cancellation after 100 ms
returned an AbortError at 101 ms. This measures many small generated files.

### Website and copied commands

Run `npm run docs:dev -- --host 127.0.0.1 --port 4389` from the library
checkout. Open `/tools/image-inspector/` or follow **Inspect your own
image** on the homepage. The guide includes the packed setup and the
files to compare with a browser download.

Chrome and Firefox passed the development and production exercises.
WebKit passed on the built site. The discovery and conversion Playwright
files passed 27 checks across the three engines. The original homepage
photo comparison, HeLa result and code toggle still work. Local selection
requested only same-origin static code and blob URLs. No sample payload
request followed the incomplete apple header until **Add square.bin**.
Selection changes, a long filename at 320 px, keyboard and touch input,
cancellation and immediate replacement passed.

| Built site | Repeated selection in the installed package |
| --- | --- |
| [Homepage](../docs-astro/public/assets/inspector/home.jpg) and [phone](../docs-astro/public/assets/inspector/home-mobile.jpg) | Open a local file, copy the inspection and run the code |
| [Photo and copied Node code](../docs-astro/public/assets/inspector/photo.jpg) | 720 × 480, 71,548 bytes |
| [JPEG XL animation](../docs-astro/public/assets/inspector/jpegxl.jpg) | Select frame 2 and copy its command |
| [HeLa heights](../docs-astro/public/assets/inspector/surface.jpg) | Same two floats after switching to Magma |
| [Mobile apple band](../docs-astro/public/assets/inspector/mobile.jpg) | Band 35, (8,12) gives 0.9046311378479004 |
| [Mixed collection](../docs-astro/public/assets/inspector/collection.jpg) | Identical CLI and browser entries and summaries for six files, including the incomplete control |

The screenshots include USGS and the CC BY 4.0 credits above. They show
resized photos, a generated animation frame and false-color selections.
The copied browser modules ran with a browser bundle and no Node shims.
Complete HTML examples ran as native modules against a local installation.
Node and CLI bytes matched on all six selections. These included Leica
channel 1 at Z=2, JPEG XL frame 2 and Velox dataset 4 at frame 0. Browser
PNG compression differed for HeLa, Leica and Velox. Pillow found zero
differing RGBA samples across the six previews. In the larger folder exercise,
WebKit supplied 20 of 23 files, omitting hidden Zarr metadata. The site
warns about this. The CLI, Chrome and Firefox received all 23 files.

### Science handoff

Use the [Lab instructions](https://github.com/PureJsImage/PureJsImage-LabViewer/blob/3167b9468cd222b1ee48f5f1b0fd07d8917a3c2e/docs/IMAGING_WORKER.md#review-a-scan-inventory-in-science)
and the folder recipe above. The viewer uses Node 24.16.0 and Corepack
pnpm 11.21.0. For a normal checkout run `corepack pnpm install --frozen-lockfile`,
`corepack pnpm check` and `corepack pnpm dev:science --host 127.0.0.1 --port 4413 --strictPort`.
Choose **Open files**, select `inventory.json`, choose `apple/square.hdr`
and supply the two local files. Lab checks inputs before changing specimens.
The handoff accepts up to 1 MiB of JSON, 256 files and 128 MiB per group.
Choose a listed native X/Y dataset with same-folder members and full hashes.
Use the manual reader for other cases.

The published pin passed 652 tests with three skips, 26 quick browser tests
and the dry runs. All 21 reader and registered browser checks passed. In a
fresh copy of Lab, imaging, materials-analysis and workspace resolved to
the same archive as the CLI. The installed MI reader and inspection code
matched byte for byte. All seven Chromium reader and registered checks,
including linked EDS, passed on that copy.

Chrome, Firefox and WebKit opened the CLI and website inventories with
both packages. A missing binary, a same-size substitution and an invalid
inventory gave actionable errors. Cancelling a 64 MiB control kept the
previous specimen open. The 300 × 300 HeLa image showed 83.33 nm per pixel
and the two heights above to display precision. The 64 × 64 apple cube
has 120 bands. Lab slices 36 and 79 gave 0.90463 and 3.9739 at (8,12),
matching zero-based bands 35 and 78. Only the packed reader opened
`image_7.mi`, with the expected 256 × 256 shape and 0.80848 µm reading.

### From a blank directory

The [installation and command examples](image-inspector.md) ran from a
clean source archive with no sibling checkout. The guide uses ten setup
lines including the help check. It builds the library, prepares the files
and installs one tarball outside the project. No global install or manual
reader choice was needed for these exercises.

| Task | Commands after setup | Observed result |
| --- | ---: | --- |
| Extensionless photo and thumbnail | 2 | 1,680 × 1,120, then a 480 × 320 JPEG |
| Missing apple data and recovery | 4 | Exit 2 for the orphan header, then inspection, a band preview and a native value from the complete pair |
| Folder and overview | 2 | 15 groups, 12 open, 3 needing attention. Resume reused 12 inspections. |

The binary printed help and kept the legacy WDF fields. Fresh processes
took 78 ms for the extensionless JPEG, 65 ms for automatic GSF, 62 ms for
explicit GSF and 112 ms for explicit WDF, including process startup. A
misspelled flag and an occupied output both returned exit 1 and a bounded
JSON diagnostic on stderr. The package contained all 138 scientific and
36 geographic import targets. It takes an explicit band choice to inspect
the apple data quantitatively. Existing output names must change on
repeat runs, except when resuming a scan. The guide calls out both steps.

### Local checks and CI impact

Run these from the library after `npm ci`. The browser checks require the
existing Playwright browsers. The lane typecheck uses the two existing
benchmark installs described in the [benchmark guide](../benchmark/README.md).

```sh
npm run check
npm run test:slow -- --maxWorkers=3
npm run typecheck:lanes
npm run browser:test -- browser-tests/packed-browser.pw.ts browser-tests/scientific-value.pw.ts --project=chromium --workers=1
npm run test:measurement-site -- --workers=2
```

The fast check passed 7,931 tests with three skips, the generated file
checks, package types, browser build and examples. The standalone docs
build produced 243 pages. Both lane checks, both Chromium checks, 229
slow tests and 108 site tests across the three browser engines passed.
In the corpus, `npm run check` passed 100 tests and validated 127 sources,
745 cases and 43 collections. The 16-group offline comparison and optional
photo passed again against the installed CLI.
The twelve changed test files and the JPEG XL inspection suite passed
249 tests with one optional skip on each of Node 22.21.1 and 24.16.0.
In the first review, ten focused fast files on Node 26.15.0 with three
workers went from 100 tests in 12.74 s to 101 in 11.52 s.
Adding the two new files to that final
run gave 121 in 11.82 s. The observed difference for those two files was
0.30 s. Timing varies between runs.

The library adds 29 Node tests and one interaction to the existing site
suite. With the same built site and two workers, the Chrome `@smoke` run
went from five tests in 7.5 s to six in 7.8 s. The new interaction checks
local input, missing data, explicit recovery and the updated CLI snippet.
Lab adds one unit test and one browser scenario. The corpus adds
one offline test. The library selector chose the existing full run for
shared code, including the slow tier, integrations, measurement site and
browser shards. No new workflow, job, matrix entry, browser install,
service or dataset download is required. Full corpus checks, stress runs
and the staged viewer remain local.

**Open optional acquisition.** The rotated world-file test uses a generated
map. No second real pair with a verified rotated transform and matching
rights was established. The [corpus review](https://github.com/PureJsImage/PureJsImage-corpus/blob/0cce870446c7d760d81ae0239112904f465926ae/docs/inspection.md#other-candidates)
lists the unavailable, oversized, duplicate and unsuitable alternatives.

### Local review

All three upstream branches still matched their starting revisions at
review. The original Lab checkout retained its unrelated local edit. A
fresh staged install and the CLI package had the same compiled file
digest as the library used for the comparisons. Only the seven website
screenshots and the Science screenshot added binary files. The three
diffs passed `git diff --check`. The
linked reviews record final revisions, package and compiled digests and
hosted check results. Review the coordinate fix before the corpus changes.

## P. First commit and baseline

- [x] **P01** Create `docs/inspect-preview-scan.md` in the library. Make it the single durable
  milestone document. Copy the substantive acceptance criteria and every stable checkbox ID
  below, including the publication conditions. Use real Markdown checkboxes. Link it from
  `ROADMAP.md` and the prior scientific milestone. Include the base revisions, working
  branches, current status, next action, a small capability table and an evidence section. Make
  this your first local commit and keep going.
- [x] **P02** Update the checklist alongside the implementation throughout the run. Check an
  item only when you can point to working behavior and evidence. Use a short note for a partial
  item, exact limitation and next useful step. Keep lengthy logs, absolute machine paths,
  private data and generated test output out of Git. Avoid three copies of the milestone.
  Record final remote-only actions in the PR descriptions so checking a box never requires
  another CI run.
- [x] **P03** Read `docs/registered-scientific-measurements.md`, `docs/measurement-cli.md`,
  `docs/scientific-measurement-site.md`, `docs/scientific-roadmap-progress.md`, the current
  capability sources and the existing site demos. Read the corpus rules, `docs/ORACLES.md`,
  `docs/measurement-checks.md` and coverage. Check
  [issue #109](https://github.com/PureJsImage/PureJsImage/issues/109), its comments, the
  reader tests and the existing corpus cases. Verify which assumptions below still apply at
  HEAD.
- [x] **P04** Trace the shortest existing implementations before adding APIs. Look at
  `src/input-format.ts`,
  `src/scientific/{reader,library,browser-reader-catalog,browser,node,render,npy-export}.ts`,
  `src/geo/readers`, `src/geo/scientific-adapter.ts` and
  `src/analysis/measurements/{cli,inspect,node-input}.ts`. Find the existing detection, byte
  budgeting, companion resolution, rendering, measurement, worker and package export code.
  Reuse it. No second registry or parallel image pipeline.
- [x] **P05** Capture a small before/after baseline on the same machine. Use a clean packed
  consumer, relevant existing tests, ordinary browser import size, small JPEG preview,
  scientific range read, worker startup and CLI behavior. Record the test tier and CI selection
  for the affected files. Measure real results. Separate existing failures from regressions.
- [x] **P06** Reproduce the gap. On 0.28.0, the CLI rejects reader-free inspection of the
  homepage JPEG and HeLa GSF, while the public candidate loader plus scientific registry can
  open both and the Raman WDF. Try these from the baseline, including the explicit WDF command.
  Inspect the actual files using their first 2,048 bytes for candidate selection where
  appropriate. A candidate is a hint. Preserve final reader validation. Get one useful
  end-to-end path working early, then broaden it.

## F. Fix Velox EMD issue #109 first

- [x] **F01** Reproduce the issue independently before changing the implementation. Use the
  source and reproducer in #109. Check the corpus and local cache first. The reference is
  [Afonso et al., Zenodo 18155452](https://doi.org/10.5281/zenodo.18155452), member
  `Fig_8&9_STEM_TEM images/0049 - Ti42Nb05c 180 kx HAADF-BF.emd`. Expected member SHA-256 is
  `1b56287875befc9400da37bfb4c4122d7c945d511bf0fd4281bb936d3c1e4c25`. Verify it. Prefer
  bounded retrieval of the member where supported. Keep the large source external.
- [x] **F02** For dataset `d942b70566854ee898a16c2cb3fb3ab9`, verify the HDF5 path
  `/Data/Image/d942b70566854ee898a16c2cb3fb3ab9/Data` with h5py or an equivalent independent
  implementation. The reported stored shape is `(420, 467, 77)` indexed `[y, x, frame]`. The
  expected public image is 467 wide by 420 high with 77 frames. Frame 0 at zero-based
  `(144,81)` must return **27419** and `(81,144)` must return **24757**. Check an off-center
  rectangle and another frame too. Compare RosettaSciIO where available. Reconcile any
  disagreement before changing expectations.
- [x] **F03** Add a failing tiny asymmetric regression using the existing Velox fixture
  machinery and `tests/velox-emd-reader.test.ts`. Encode the source in independently justified
  storage order. Use unequal axis lengths, distinct X/Y/frame contributions and a non-square
  crop. Verify descriptors, sample values, frame series and plane reads against hand-computable
  values. Include a boundary pixel where swapping coordinates fails. Avoid a fixture that
  repeats the reader's own assumption.
- [x] **F04** Fix the image storage-to-logical axis mapping at its source. Audit X/Y spacing,
  origin, stride, chunk selection, fixed axes and series, including reversed display axes where
  the API permits. Preserve bounded region reads. Audit other known layouts, spectra, FFTs and
  generic HDF5 users. The four SpectrumStream datasets already have the reported correct
  dimensions. Do not transpose every EMD dataset or infer physical co-registration from equal
  shapes.
- [x] **F05** Check the existing Velox corpus results against independent raw indices.
  Investigate any expectations that followed the old bug. Preserve historical comparison
  records. Put corrected evidence, source revision and reasoning in the corpus. Add a short
  compatibility note for anyone using the old coordinates in saved work. Verify the fix again
  through the new inspector and preview path. If the original file is inaccessible, retain the
  independently constructed regression and be explicit about what was actually verified. Never
  claim a real-file rerun you could not perform.

## M10. Inspect an unfamiliar file

- [x] **I01** Provide one simple, typed, optional public inspection API with tiny Node and
  browser examples. Prefer a short subpath such as `purejsimage/inspect` with platform-specific
  adapters if needed. Choose names that fit existing conventions. Use strict TypeScript, no
  `any`, no unchecked input assertions. One portable implementation supplies the CLI, website
  and viewer. Keep filesystem handling, Node globals and Node types out of the browser graph.
- [x] **I02** Accept the pertinent existing source types. Cover Node paths, bounded
  random-access sources, browser File/Blob, bytes and explicit sets of companion files.
  Preserve range and abort support. Avoid forcing a complete file read, full decode,
  full-source hash, unbounded directory enumeration or eager reader imports just to answer an
  inspection request. A remote source supplied through an existing adapter may be used. No
  implicit network lookup.
- [x] **I03** Integrate all three existing catalogs at the discovery level. Reuse ordinary
  format recognition, the generated scientific signature index, candidate loaders, reader
  probes and geo descriptors. Load a small bounded candidate set, share header reads, then
  validate the contents. Preserve explicit selection for readers and layouts when evidence is
  insufficient. Keep ordinary image imports small and all optional scientific and geo code
  lazy. No eager import of all readers through a barrel or help command.
- [x] **I04** Exercise extensionless and misleading filenames, generic binary input, ambiguous
  XML, JPEG with specialized metadata, plain TIFF, OME-TIFF, whole-slide TIFF, GeoTIFF, HDF5
  variants and a real companion pair. A generic container signature alone cannot justify a
  vendor, acquisition or CRS. If two interpretations are valid, return useful alternatives or a
  selection request. Prevent generic fallbacks from hiding a recognized corrupt or incomplete
  acquisition. Preserve useful partial reads.
- [x] **I05** Define a compact, deterministic, versioned JSON result with stable
  machine-readable status and reason codes. Distinguish recognized, confirmed open, partial,
  missing companions, ambiguous, unsupported, malformed and exceeded limits. Distinguish what
  has been verified from what a reader might support. Opening metadata does not certify all
  pixel data. When a user must act, identify the exact missing input or choice and the valid
  next step.
- [x] **I06** Report the relevant reader, format, logical resources, dimensions, datasets, axes
  in order, native sample type, channels/frames, units, scale and calibration evidence, spatial
  reference where known, no-data, levels, supported operations and limits. Include only fields
  that apply. Separate stored size from display size and pixel indices from physical
  coordinates. Keep missing calibration unknown. Bound arrays, strings, metadata and dataset
  lists, indicate omissions and provide a way to choose a dataset beyond the first page. Do not
  dump raw patient, device, path, GPS or XML metadata by default.
- [x] **I07** Give an agent a short actionable route from each supported result to a preview, a
  native selection or an existing measurement command. Prefer structured options or argument
  arrays with a human-facing rendering. Make the examples consumable directly. Never turn a
  filename or embedded metadata into executable code or an unescaped command. Keep JSON finite
  and precise for large offsets and native samples.
- [x] **I08** Extend the installed `purejsimage` executable. Support automatic `inspect FILE`
  and `inspect --input FILE`. Make explicit `--reader gsf` work. Preserve released explicit
  measurement reader names, aliases, flags, help, exit semantics, machine-readable envelopes,
  limits, registered jobs, `plan`, `run` and `verify`. Test the 0.28 workflow. Avoid flag
  collisions. Add clear command-specific help, no interactive prompts, predictable exit codes,
  JSON on stdout and bounded diagnostics on stderr. Document partial-success behavior.
- [x] **I09** Show representative successes on JPEG, PNG, WebP, TIFF, GSF, WDF, FITS, a
  multi-plane microscopy file, Velox EMD, ENVI, a georeferenced raster and at least one
  directory-backed dataset. Exercise an incomplete ENVI pair and a genuinely ambiguous or
  unsupported input. Document discovery, inspection, preview and extraction separately for
  each. Enumerate coverage from actual registrations and tests. Avoid a hard-coded per-demo
  switch or a claim that every recognized format is readable.
- [x] **I10** Keep explicit opt-ins intact. In particular HEIF/HEIC must stay experimental and
  must never auto-activate, be included in standard codec sets or be decoded by the default
  demo. Respect current resource and platform policies. Confirm a simple JPEG use case still
  works without importing scientific, geographic or CLI implementations.

## M11. Preview, select and extract

- [x] **V01** Expose a small optional preview API and `purejsimage preview` using the same
  resolved inputs as inspection. Accept a caller-selected dataset, level, region, fixed axes,
  channel/frame and output bounds. Define deterministic defaults when a safe choice is clear
  and report every implicit choice. For incompatible datasets or unknown axes, ask for a
  selection in the result. Avoid silent first-channel or first-dataset mistakes.
- [x] **V02** Render everyday images with the existing orientation, decode-scale, resize,
  alpha, color and encoding paths. Provide a small preview PNG by default and a common photo
  output such as JPEG using existing codecs. Make a source with transparency behave
  predictably. A 6000 × 4000 baseline JPEG thumbnail must use the existing low-memory path.
  Verify decoded dimensions, orientation and representative output pixels with an independent
  tool.
- [x] **V03** Render native scalar, signed, floating-point and high-bit-depth data with
  existing scientific rendering code. Use a bounded, reproducible display range or percentile
  sample, record the selected range, method and units, and handle constant arrays, non-finite
  data, masks, negative values and all-no-data planes deliberately. Never alter the source
  values for display. Keep colorized pixels, native sample values and physical measurements
  clearly distinct.
- [x] **V04** Use existing pyramids, overviews, tiles, slabs, streaming decoders and range
  reads where available. Select appropriate resolution before reading. Cap requests, bytes,
  output pixels, scratch space, decompression, work and open handles using existing limits. A
  resized output alone does not establish bounded input work. If the reader cannot stay within
  the stated budget, return an honest refusal with a smaller valid alternative where possible.
  Cover a large tiled image and a scientific dataset with measured reads.
- [x] **V05** Implement at least one real use of each relevant family. Show a calibrated
  surface, astronomical FITS image, microscopy stack and geographic raster. For a Raman or
  hyperspectral cube let the user select a real band or documented projection and expose the
  corresponding native spectral coordinate. Show a spectrum or table when a 2D rendering would
  misrepresent the data, or offer an accurate inspection-only result. Never invent a dense map
  from sparse measurements.
- [x] **V06** Make bounded contact sheets for a stack, time series or selected channels. Use
  deterministic sampling and record exact plane identifiers, labels, order, extent and display
  policy. Include a mapping from cells to source selections. Make known missing planes or
  unreadable inputs visible. Use a shared scale where comparisons require it and explicitly
  identify independently normalized panels.
- [x] **V07** Make a useful quantitative operation available without building a new analysis
  engine. Connect the inspection result to reading a native point and extracting a selected
  numeric region or plane. Reuse `readScientificValue`, the existing NPY exporter, public
  measurement APIs and existing calibrated export workflows where applicable. Provide a
  straightforward runnable JS example and a CLI route for a bounded native selection. Use a
  small `extract` command only if existing commands cannot do this simply. Record axis order,
  origin, units, precision, masks and any essential sidecar metadata. A PNG preview is never a
  quantitative export.
- [x] **V08** Prove native values survive a display change. On `hela-z.gsf` the difference
  between zero-based (144,81) and (81,144) is approximately **+7.81 nm** after converting
  metres to nanometres. Compare unrounded samples with independently read float values. On the
  Velox file the same coordinates have different units and expected integers from F02. Verify
  each in its own coordinate system. Check a native export with an independent reader.
- [x] **V09** Return concise preview metadata, source selection and any limitations with the
  output path or browser bytes. Protect original files, reject collisions and invalid output
  dimensions, close sources, release blocks, cancel stale work and clean incomplete outputs.
  Make repeated reads and changing selection safe. Keep all substantial pixel work off the
  website's main thread.
- [x] **V10** Exercise the packed CLI and a real browser on the same inputs. Compare selected
  planes, reconstructed source coordinates, validity and native values. Compare decoded pixels
  under an appropriate tolerance for lossy or color-managed results. Do not require different
  encoders to produce byte-identical files.

## M12. Work through a directory

- [x] **S01** Add `purejsimage scan DIRECTORY` and a reusable collection API. Separate Node
  enumeration from portable grouping, inspection and reporting so a browser can supply a list
  of explicitly selected files. Default to read-only inspection. Generate previews, contact
  sheets and transformed outputs only when requested. No automatic upload or remote
  dereferencing.
- [x] **S02** Walk nested directories deterministically with bounded enumeration, open
  descriptors and concurrency. Document hidden files and depth/count limits. Do not follow
  symlinks by default, escape the selected root, resolve absolute paths from untrusted headers,
  consume special files or recurse into generated outputs. Normalize portable relative paths
  without losing directory identity. Handle duplicate basenames, Unicode, unreadable entries,
  large directories and changes during a run. Avoid holding all file bytes, readers or previews
  in memory. Stream or cap the index where necessary and clearly report limits.
- [x] **S03** Group logical acquisitions using existing reader evidence. Cover ENVI
  header/payload, one other true companion family such as imzML/ibd or EDAX, a georeferenced
  raster with a sidecar and a directory dataset such as OME-Zarr. Verify each actual supported
  pairing. Recognize a store before descending into thousands of chunks as standalone images.
  Do not guess a match from a basename across folders or group different experiments based only
  on equal image size. Preserve unresolved companions and ambiguities as useful records.
- [x] **S04** Write a versioned machine-readable inventory with stable relative identity,
  members and roles, status, reader evidence, dataset summary, dimensions, units, calibration,
  actionable limitations and optional paths to outputs. Include summary counts for physical
  files and logical datasets separately. Provide compact stdout for agents when writing a file.
  Keep timing and absolute machine paths out of deterministic content. A malformed file should
  not discard unrelated valid records. Specify CLI behavior for mixed results and a fatal
  failure.
- [x] **S05** Show meaningful differences within a collection. Flag inconsistent shapes,
  missing bands, calibration differences and incomplete members relative to a declared
  expectation or defensible peer group. Report the reason. Avoid treating mixed valid formats
  as one incompatible experiment. Recover partial metadata when operations need more data.
- [x] **S06** Build an optional navigable overview from the same thumbnail implementation as
  M11. Produce a portable contact sheet plus a mapping to individual inputs and selections.
  Support paging or a documented cap. Provide a simple local browsing experience using the
  website's collection view or a lightweight static local index. Keep names and metadata inert
  and escaped. No server, database or second viewer framework.
- [x] **S07** Make batch work useful. Permit one bounded operation across compatible entries,
  at minimum generating thumbnails with deterministic, collision-safe output names. Also
  demonstrate reusing one existing quantitative recipe or native region selection across
  compatible acquisitions. Validate axes, units, shape and calibration before applying it.
  Include two successes and a third case correctly skipped with an actionable reason. Use
  existing job and replay facilities. No general workflow language.
- [x] **S08** Implement interrupt and resume for requested batch outputs. Reuse the inventory
  or a simple checkpoint. Record the relevant input identity, companion identities, selection,
  operation parameters, schema and implementation identity. Invalidate stale results when any
  dependency or output changes. Write finished outputs atomically where supported. Treat
  checkpoint data as untrusted. Never silently label a size/mtime comparison as content
  verification. Avoid hashing every byte of huge files during routine inspection. Offer
  explicit strict verification for results that need it, or recompute if reuse is unsafe.
- [x] **S09** Show a deterministic interruption drill. Stop after some output, resume, prove
  completed matching work was reused, then modify one sidecar, delete one thumbnail, change one
  option and rerun. Check invalidation and no duplicates. Verify a corrupt or relocated
  inventory cannot overwrite sources or write outside the intended output area. Prefer one
  small focused fixture plus a richer local comparison.
- [x] **S10** Build a reproducible mixed-directory walkthrough using a checked-in recipe or
  script that assembles allowed inputs outside Git. Include an ordinary image, GSF, FITS or
  another stack, a complete pair, an incomplete pair, a renamed input, a geo case, one
  unrelated file and one malformed control. Include nested same-name files and one directory
  store. Document expected grouping and counts for the exact selection. Demonstrate a
  nontrivial local larger run using cached files or a generated file list with measured work,
  memory and cancellation. Label any stress data honestly.

## C. Corpus work in parallel with the library

The corpus is an independent record of the data and the correct result. Source quality matters
more than the number of files. At planning time the corpus showed 736 cases, with 57 of 172
families in `numericalCasesByFamily` having one numerical case and 112 having at most two.
Recompute these numbers on the actual starting revision. A case is not necessarily a separate
acquisition.

- [x] **C01** Read `generated/coverage.md`, the prior single-case review in
  `docs/measurement-checks.md`, `docs/ORACLES.md` and the existing `acquisition-variants`,
  `real-scientific-demos`, `registered-measurements` and numerical smoke collections. Locate
  related records by checksum before adding anything. Rank coverage holes by the chance of a
  plausible wrong result. Start with the Velox file and all examples used in the website
  acceptance run.
- [x] **C02** Add or correct the external Velox reference for #109. Record exact source,
  archive member, measured sizes, digest, rights and independent method. Pin the dimensions,
  axis order, asymmetric point pair, a crop and a multi-frame check. If the same bytes are
  already present, extend the evidence without duplicating them. Keep registration claims
  separate. Document any disagreement between existing expectations and independent tools.
- [x] **C03** Investigate at least ten currently thin families. Aim for **six or more
  materially different real acquisitions across six families** in addition to the #109
  correction, with genuine independent numerical checks. Try several sources when one fails. A
  second crop of the same image, a re-encoding or a synthetic mutation does not count as a
  second acquisition. For unreachable candidates substitute another high-value family and
  record the concrete outcome. Never lower the provenance bar to hit a number.
- [x] **C04** Use this starting queue and adjust it against current coverage. Search existing
  source records, pinned upstream reference projects and authoritative public archives. These
  are research leads. Establish actual availability, file-specific rights and independent
  reference values for every accepted case.

| Candidate | What a second acquisition should test | Independent evidence to seek |
| --- | --- | --- |
| FITS | Another HDU layout, scaling, blank values, axes or an actual cube | Astropy and raw header/cards plus selected values |
| GeoTIFF | Non-square tiles, overview levels, nodata, transform or axis sign | GDAL or rasterio, corners, interior cell and mask |
| Micro-Manager | Multi-position, channels, time order or a companion set | Project sample data, tifffile or Bio-Formats and acquisition metadata |
| ScanImage | A different acquisition with interleaved frames or channels | ScanImage metadata, independent TIFF page mapping |
| Aperio SVS | A second instrument or pyramid, level dimensions and a nonzero tile | OpenSlide's test data after explicit rights and privacy review |
| FLIR | Embedded visible JPEG versus native thermal values | Independently extracted raw samples and metadata, no inferred temperature |
| Imaris IMS | Chunked multi-resolution C/T/Z selection | HDF5 dataset indices, level dimensions and native samples |
| NCEM EMD or another HDF5 family | Container discrimination, distinct dimension conventions and units | h5py plus a second reader where feasible |
| Image with world file | Half-pixel origin, rotated axes or a missing sidecar | An independently computed affine check and GDAL |
| Tofwerk fibTOF or MLA xpoints | Different acquisition shape, stored spectra or an absent companion | Raw stored indices or records and a domain reference reader |

- [x] **C05** Broaden actual support wherever the new files expose a tractable gap. Spend most
  of this effort on independent variants and the rest on missing discovery, companion or
  preview paths. Prefer useful real variants with an independent oracle. Keep genuine
  unsupported profiles clearly identified. Avoid adding a speculative vendor reader just to
  increase a count.
- [x] **C06** Create a small focused discovery/preview/collection comparison set using existing
  cases wherever possible. Pin expected logical grouping, candidate versus confirmed format,
  native dimensions and values, orientation, selection, companion roles, what can still be
  done, and the correct refusal. Include shared containers, misleading names, missing files,
  wrong siblings and bounded invalid inputs. Use recipes for renames or removals instead of
  copying bytes. Keep a tiny offline selection separate from larger opt-in inputs.
- [x] **C07** Build independent oracles with tools appropriate to the data. Compare source
  arrays, selected coordinates, masks and decoded preview properties. Establish explicit
  tolerances for lossy data. Reuse existing Python and TypeScript harnesses. Where a reader and
  oracle disagree, isolate the stored bytes and convention, record the decision, retain
  contrary evidence and correct the responsible implementation. PureJsImage cannot be its own
  sole reference.
- [x] **C08** Follow the corpus canonical data model. Measure SHA-256 and byte counts. Pin
  immutable revisions, source and asset-specific license evidence, attribution, required
  modifications notices, permitted redistribution and privacy review. Keep unclear, sensitive,
  medical, identifying, restricted and large bytes external as policy requires. Never assume a
  code license covers data. No large binaries or network-dependent tests in library or website
  CI. No unreviewed human-derived data or vendor files in screenshots. Keep downloads bounded,
  verified, opt-in and outside the worktree.
- [x] **C09** Regenerate derived views with `npm run corpus -- build-index`. Edit canonical
  records and `README.template.md` where necessary. Preserve old pinned comparisons and
  segregate PureJsImage-specific downstream results. Keep detailed metadata reports local.
  Provide the exact acquisition and verification commands, a concise before/after coverage
  table, family and unique-acquisition deltas, vendored bytes, unavailable inputs and what
  could not be checked.
- [x] **C10** Run corpus `npm run check`, verify the focused collection offline and compare
  against the local built library using
  `npm run report:purejsimage -- --library ../PureJsImage --collection NAME --offline` with the
  actual path and collection. Use the existing measurement and numerical checks for affected
  cases. Run the broader cached comparison locally and account for mismatches, unavailable and
  unsupported cases separately. A clean checkout of either repo must still pass its normal
  checks without its sibling or any unpushed SHA.

## W. Website, live demos and documentation in PureJsImage

The website is a primary deliverable. Build a tool someone will bookmark. Keep the web-first
positioning, the existing scientific visibility, Old Faithful and the HeLa feature. No homepage
redesign or wholesale README rewrite.

- [x] **W01** Add a polished, discoverable local inspector in `docs-astro`. Prefer
  `/tools/image-inspector/` unless an existing route can serve this purpose cleanly. Integrate
  it with Tools, the relevant demo and guides, CLI docs and site search. Add a restrained link
  near the existing homepage examples and in the appropriate README section. Keep heavy code
  and sample downloads off the initial homepage path.
- [x] **W02** Design the first view around a clear action such as **Open an image or dataset**.
  Offer a real file picker, drop target, multiple-file selection and a short row of
  recognizable example thumbnails. Explain that local files stay on the device. Opening a real
  bundled example must use the same public inspection and preview pipeline as choosing those
  bytes locally. Avoid a wall of configuration, an empty dashboard or a JSON dump as the first
  view.
- [x] **W03** In the result view make the preview prominent. Show format, dimensions,
  meaningful units, chosen dataset or frame, file size and what the user can do next. Offer
  only applicable controls. Include the original versus display distinction, a compact
  expandable JSON result, preview download and a clear way to start over. Preserve the last
  valid result on a recoverable error only if clearly labeled. Never let a stale worker
  response replace the current selection.
- [x] **W04** Build **Demo 1, Old Faithful**. Use
  `docs-astro/public/demo-data/old-faithful.jpg`, the 1680 × 1120 derivative. Preserve the
  USGS credit and transformation notes. Detect it without an extension hint, display
  dimensions, let the user choose a thumbnail width or byte target, actually produce and decode
  the result, show dimensions and bytes, and download it. Reuse the existing Old Faithful
  implementation where sensible. Make the equivalent code short enough to copy into a web
  project.
- [x] **W05** Build **Demo 2, HeLa height map**. Use `scientific/hela/hela-z.gsf` under the
  same demo-data root. Detect the 300 × 300 surface, show the 25 × 25 µm field, let the user
  pick two points in the native grid and display the height difference. Start with the verified
  7.81 nm example. Supply keyboard or numeric-point controls. Changing the display range or
  palette must leave the measured result unchanged. Show the original credit and link to the
  existing deeper explanation.
- [x] **W06** Build **Demo 3, missing companion and recovery**. Use the real apple ENVI pair
  `scientific/apple/square.hdr` and `square.bin`. Try the header by itself, show what can be
  learned and which file is required, then let the user add the payload without reloading.
  Confirm the logical acquisition and let them change a band, see the preview and inspect a
  native sample. Prove the demo does not silently fetch the missing file in the incomplete
  state. Never imply that the published sample is the complete study.
- [x] **W07** Build **Demo 4, browse a collection**. Offer a small on-demand mixed selection
  containing Old Faithful, HeLa, the ENVI pair and a suitable stack, FITS or geographic
  example. Add a deliberate incomplete or unsupported entry clearly labeled as a control. Show
  logical groups, thumbnails and useful skipped reasons. Let the user open an item, select a
  plane or band, download a compact inventory and compare the same inputs with the CLI. Support
  local multi-select and a folder picker where supported, with an ordinary picker fallback.
  Keep large demos opt-in.
- [x] **W08** Demonstrate one meaningful multi-plane or geographic operation beyond those four
  paths. Reuse an existing cleared example such as the Leica stack, Eagle FITS or an existing
  approved geographic sample. Let the user choose a plane, overview or region and show the
  exact selection. The collection view can provide this interaction. Use existing verified
  decompression and labeling for packaged assets. A static rendered photograph cannot stand in
  for an instrument file.
- [x] **W09** Implement **Copy JavaScript** and **Copy CLI command** tied to the active input
  and selection. Give Node and browser variants where appropriate. Use public exports, minimal
  imports and documented file bindings. Prefer plain runnable JavaScript. Include
  prerequisites, bytes or paths, companion selection, axis indices and cleanup. For user files
  use safe relative placeholders or file inputs, never guessed absolute paths. Escape names,
  avoid interpolation of arbitrary metadata into executable code and never execute
  user-supplied text. Ensure copy, empty, error and success states work. Execute representative
  copied snippets in a clean packed consumer and a browser, including a changed selection.
- [x] **W10** Keep interactive work local, lazy and cancellable. Reuse the site worker
  patterns, selection logic and verified sample catalogs such as
  `docs-astro/src/scripts/scientific-samples.ts`. File contents, names, paths, dimensions,
  metadata and previews must not leak through telemetry, query strings, logs or third-party
  services. Sample fetches may use existing first-party assets on demand. Inspect network
  activity while opening a local file. Revoke object URLs, close sources and release buffers
  after replacement.
- [x] **W11** Verify the actual rights for every bundled sample and derived screenshot. Reuse
  the existing demo-data sources, integrity entries, sample pages and attribution plumbing.
  Show appropriate credits, license links, modification notes and download links. Distinguish
  real files, selected crops, derived previews and deliberately generated controls. Do not
  attach a sample credit to a user's unrelated file. Keep site builds offline and independent
  of corpus and viewer checkouts.
- [x] **W12** Write a short Quick Answer guide, a working CLI walkthrough and a JavaScript
  cookbook for the new flow. Include successful and partial JSON, error codes, missing
  companions, memory limits, ambiguous inputs, native versus display values, scan and resume
  semantics and a practical support matrix. Keep existing measurement guides current. Offer an
  agent a short path from `--help` to a verified selection using the repo's existing
  Markdown/search/agent documentation surfaces. Update generated docs from their sources. Do
  not duplicate specs by hand or create hundreds of thin pages.
- [x] **W13** Distinguish published features from the branch. The website demos should exercise
  the checkout. Supply a tested local tarball route for unreleased features. Do not tell users
  that today's npm version already exports them, point a CDN at a nonexistent release or switch
  existing working stable examples to an unavailable version. Keep existing 0.28 examples
  runnable. Clearly record the minimal publication follow-up.
- [x] **W14** Test at actual desktop and narrow mobile widths in a real browser. Inspect
  rendered screenshots. Check keyboard navigation, labeled controls, visible focus, touch
  selection, contrast, long filenames, horizontal overflow, loading feedback, repeated sample
  switches, cancellation and recovery. Use a built site as well as development mode. Check
  browser console errors and navigate to the tool from the homepage. Confirm the original Old
  Faithful and HeLa interactions still work.
- [x] **W15** Capture a small set of useful screenshots from the final running build. Show a
  desktop photo and copied code, the scientific measurement, companion recovery or a mixed
  directory, and one mobile view. Use only cleared samples. Crop or resize responsibly, retain
  credits, check legibility and include them in the final PR using an existing supported
  mechanism. Prefer attachments where available or small useful documentation images referenced
  by the guide. No screenshot-only branch, enormous binaries, base64 PR bodies or fake
  screenshots.

## L. Focused LabViewer integration

Keep this small. Scope it to the Science workbench. The other two projects must function well
on their own. Leave Atlas changes, hosting and unrelated Cloudflare Geo issues alone.

- [x] **L01** Read the viewer's `AGENTS.md` and referenced product, architecture and quality
  guidance. Inspect current file opening, Supported formats, multi-file selection and the
  imaging worker. Build on these. Add one useful workflow for reviewing a mixed selection,
  seeing which files belong together and opening a selected compatible dataset in the existing
  workbench. Display missing companions, calibration limits and ambiguous choices in plain
  language. Keep the existing quick single-file path quick.
- [x] **L02** Prefer a small integration using the portable inventory produced by M12. Let a
  user open the inventory, review a bounded list and explicitly select the corresponding local
  files. Validate the schema, versions, limits, relative identities and available input
  evidence before binding. Treat the inventory as data. Never fetch a URL, read a path, run
  code or trust a measurement just because the file says to. Reopen with the existing worker,
  compare the live descriptor, flag mismatches and retain the existing manual reader choice.
- [x] **L03** Keep the normal viewer build working against its already published PureJsImage
  dependency and tracked lockfile. The inventory handoff should give real value with that
  dependency. Use the package's public exports only. Put live reader objects in
  `packages/imaging` and its worker. Keep JSON contracts bounded. Do not copy discovery,
  grouping or numerical algorithms into the viewer, invent a second scanner or add a
  permanently duplicated compatibility layer.
- [x] **L04** Also test against the actual new library locally. From a clean built library run
  `npm pack --offline --ignore-scripts --pack-destination TEMP_DIR` and use the returned
  archive path. Prefer an existing documented local override. Otherwise stage a disposable copy
  of the current viewer outside the tracked checkout and apply an override for every direct
  PureJsImage consumer in that copy only. Use its pinned Node and Corepack pnpm versions. Keep
  archives, modified manifests and temporary lockfiles out of Git. Use a fresh artifact or
  staging directory when rebuilding. Confirm the worker uses the intended compiled
  implementation by behavior or build content, not just the version string.
- [x] **L05** Provide a short reproducible way to run the integration locally using the final
  packed core, including the real dev command, sample directory creation and what to click. No
  waiting for npm publication. If an optional new public import would break the published
  build, use the validated inventory handoff as the default and test the richer integration
  only in the staged consumer. No imports from private source paths, fake declarations or
  committed local dependency references.
- [x] **L06** Exercise a real selection, a wrong file, a missing companion and recovery, one
  invalid inventory, cancellation and replacement. Confirm that a selection opens at the same
  dimensions and values as the website and CLI for compatible readers. Recheck the existing
  linked EDS example. Capture one clear Science screenshot. Run the normal viewer checks with
  its published dependency and a focused browser check with the local archive. Separate
  unrelated preexisting Cloudflare Geo failures in the report. Do not change infrastructure or
  weaken tests to hide them.

## Q. Evidence and fast CI

Treat fast CI as a design requirement. Be ambitious in local verification and economical in
permanent CI. The milestone list describes outcomes, not a demand for a new test suite for
every checkbox.

- [x] **Q01** Before adding tests, identify existing coverage, fixtures and affected CI
  selectors. Extend the closest focused tests. Reuse tiny deterministic byte arrays, small
  asymmetric fixtures and table-driven cases. A single good test can cover many checklist
  entries. Remove redundant tests introduced during development. Avoid testing internal
  function layout, prose snapshots or every possible option combination. Preserve existing
  useful checks, tolerances and regression protection.
- [x] **Q02** Aim for no new required workflow, job, matrix entry, dependency install, browser
  startup, network download or service. Keep added routine unit-test time to a few seconds or
  less where practical. Fold one short browser interaction into existing smoke coverage if it
  proves a new boundary. Run exhaustive browser cases, corpus comparisons, large file I/O,
  memory profiling, screenshot review and stress checks locally or through existing opt-in
  facilities. Never run a 138-reader sweep, bulk corpus sync or live-model evaluation on every
  PR.
- [x] **Q03** Avoid repeated subprocesses for CLI parsing tests. Exercise the shared functions
  directly and keep a small installed-binary smoke test for actual packaging and stdout. Use
  existing benchmark and corpus tooling. Preserve relevant path-based test selection. Do not
  change workflow triggers, reduce existing coverage, suppress failures or set fragile
  wall-clock assertions to manufacture faster CI.
- [x] **Q04** Measure baseline and final relevant test duration on comparable runs. Report
  changed test counts, estimated added runtime and any CI job selection change. Record cold
  startup, ordinary bundle size, optional chunks loaded, source bytes and requests for
  inspection versus preview, dimensions and peak memory for representative inputs. Distinguish
  logical requests, physical bytes and measured process RSS. Check for resource leaks on
  repeated files and cancel. If a metric regresses materially, diagnose and simplify before
  handoff.
- [x] **Q05** Follow the actual library handoff gates. Run `npm run check`, a real browser
  exercise for browser changes and the required benchmark lane typechecks for affected imports.
  Use `npm run check:full` or the additional slow tier when the repo requires it. Avoid
  needlessly running gates twice when one includes the other. Verify generated catalogs, docs
  build, examples, package types, exports, CLI executable and browser imports. Use the existing
  measurement-site smoke tools as appropriate. Run the corpus and viewer handoff gates,
  ordinarily `npm run check` and `corepack pnpm check` in their respective checkouts.
- [x] **Q06** Pack the final built library. Install that exact archive in a clean directory
  outside the monorepo. Exercise public Node APIs, CLI help and errors, explicit legacy
  measurements, automatic inspection, calibrated previews, numeric export, scan and resume.
  Confirm dynamic reader chunks are present in the tarball. Test a browser consumer without
  Node shims. Confirm core and docs work with no sibling checkout and default viewer works with
  its published pin.
- [x] **Q07** Run the following acceptance exercise from the documented setup as a new user.
  Record actual commands, result summaries and limitations, not just green test counts. Check
  the same facts from independent references. Keep expensive evaluation out of normal CI.

| Task | Evidence required |
| --- | --- |
| Unknown photo | Extensionless Old Faithful opens at 1680 × 1120. A new thumbnail decodes at the requested size. Copied code reproduces it. |
| Scientific surface | HeLa has a calibrated 300 × 300 grid. Two native values give +7.81 nm. Palette changes leave those values unchanged. |
| Rectangular microscope | F02 dimensions and both asymmetric values agree in plane and series access. The preview has the right orientation. State the exact source tested. |
| Ambiguous container | A generic HDF5 or TIFF header cannot silently select the wrong vendor. A valid specific file still resolves. |
| Missing companion | The ENVI header alone explains what to add. Supplying the correct bytes enables a verified native sample. A conflicting sibling cannot be silently accepted. |
| Stack or map | A changed plane, band, level or region yields independently checked values. A large input uses bounded reads or explains its budget refusal. |
| Mixed directory | Files and logical groups agree with the expected inventory. Good entries survive bad ones. A contact sheet maps to originals. A resumed operation invalidates stale work. |
| Three consumers | CLI, built website and Science workbench agree on a compatible real dataset. The normal viewer still starts without an unreleased package. |

- [x] **Q08** Do a short usability pass with only the public docs and installed package. Try
  one ordinary file, one unfamiliar scientific pair and one mixed folder from a blank
  directory. Count commands, manual reader choices, setup steps and obvious failure points.
  Improve the path where it is unnecessarily difficult. Record measured observations only. Do
  not invent token savings, adoption numbers or comparative performance claims.

## H. Finish locally before publishing anything

- [x] **H01** Review every changed file against its upstream base in all three repositories.
  Remove dead code, redundant abstractions, debug output, accidental binary growth, unrelated
  generated churn, permissive fallbacks and tests that repeat the same proof. Review copied
  snippets, path handling, safe output writes, resource lifetimes, and generated data
  provenance. Keep focused local commits in a readable order.
- [x] **H02** Fetch the latest upstream default branches read-only. Reconcile new upstream work
  locally without losing existing user changes. Rebuild and rerun affected checks after any
  integration changes. Ensure the tested archive corresponds to the actual final library code.
  Keep final hashes in PR descriptions where a self-reference would be impossible. If the
  corpus needs a new comparison pin, prefer its existing opt-in mechanism, pin the finished
  local library commit once and test against that exact build. No floating branch references or
  reciprocal dependency on an unpublished commit.
- [x] **H03** Finish the master checklist locally. Record commands that a reviewer can run, a
  short evidence table, actual results, CI deltas, supported and unsupported profiles,
  companion checkout instructions, sample sources and any true external gaps. Check each ID
  against the diff. A blocked optional acquisition remains visibly open with its reason. Do not
  use an open item to disguise a skipped deliverable. Commit the final milestone state before
  the first push.
- [x] **H04** Perform one last cross-project readiness review. All required implementation,
  documentation, screenshots, corpus records, normal local validation, staged viewer validation
  and PR text should be ready. Check `git diff --check` against each base, final status, local
  commit lists, unexpected files and publication targets. Confirm no private files, downloaded
  vendor datasets, tokens, machine-specific paths, tarballs, caches or accidental lockfile
  edits are staged. Mark this local gate complete only after the review succeeds.

## Publication after local review

These are final remote actions. Track their result in the PRs and final response. Do not add an
extra commit just to mark a remote action complete.

1. **Only after H04 across all three projects**, push each finished branch once, starting with
  the library so any immutable reference resolves, then the corpus, then the viewer. Check
  whether a PR already exists for that exact head. Open one consolidated ready-for-review PR
  per project against its correct default branch. Reuse the PR if resuming after a partial
  publication. Never push a draft to get started.
2. Give each PR a short explanation, the smallest useful reproduction, a summary of changes,
  local and independent verification, known boundaries, CI impact and relevant screenshots or
  evidence. Include `Fixes #109` in the library PR when the fix is substantiated. Describe the
  actual evidence. Use clear project-specific titles such as **Inspect, preview and scan images
  and scientific datasets**, **Verify file discovery and native values across real
  acquisitions**, and **Review dataset inventories and open matching files in Lab**.
3. Once the PR URLs exist, cross-link all three by editing their descriptions. Include the
  exact tested revisions, any recommended merge order and any future release-only step. Keep
  the library and website usable independently. Avoid opening issues, posting unrelated
  comments or changing repository settings.
4. Inspect live CI on the actual final PR heads. Fix attributable failures locally, rerun
  focused checks and batch only necessary corrections onto the same branches and PRs. If a
  correction changes a cross-project result, revalidate the affected consumers. No repeated
  speculative pushes, no bypassing required checks and no replacement PRs. Ignore the known
  unrelated LabViewer Cloudflare Geo problem. Report any genuine service blockage or pending
  checks accurately.
5. Return the three PR links, exact final commits, concise status of #109, what to try first,
  exact local website and viewer startup instructions and how to reproduce the folder demo with
  the packed library. Summarize the corpus delta, measured CI impact, sample licenses, real
  versus generated evidence and remaining limitations. Do not merge or publish a release. Stop
  once the requested PRs are ready and the checks have been handled.

## Review follow-up

These checks cover the second local review of the three open pull requests.
Keep the viewer on its published dependency. Verify the updated package in
a separate copy before pushing the batch.

The [limits table](image-inspector.md#limits-and-large-files) lists the
defaults and overrides. On the first PR build, a 3,840 × 2,160 RGB PNG
encoded by PureJsImage opened and advertised a preview. The full preview
and a 128 × 128 crop both failed in Node and plain browser modules. A
32 MiB override worked. The same installed-package exercise now returns
512 × 288 and 128 × 128 respectively with the defaults. An explicit
16 MiB ceiling still stops both and suppresses the preview suggestion.

The audit covered core, adapters, readers, CLI, browser and website
limits. The shared input allowance covers 144 MB of raw RGB from a
48 MP camera. JPEG XL uses the same input limit. Its packed canvas and
internal coefficients or filter planes have separate checks. The JPEG
path still uses reduced decoding and bounded rows. Preserving writer
limits, stream buffering, job budgets and inventory limits keeps a
larger source allowance from automatically increasing their memory use.
The 64 MiB metadata allowance covered the 55,991,588 bytes needed to
index the real Wetzker PTU. Selecting dataset 0 at (144,81) gave 274
counts without an override.

Small scientific planes keep the full input for range estimation.
Above 4,194,304 pixels a region reader can sample rows directly. A row
may occupy up to 8 MiB and the selected rows may span 67,108,864 source
samples per component. A reader that needs a complete plane keeps a
16,777,216 pixel cap. The separate read, pixel and buffer guards still
apply. Increasing a limit does not reserve memory.

### Packed image checks

The general sweep opened 23 files across JPEG, PNG, WebP, BMP, GIF, ICO,
AVIF, JPEG XL, HDR, Netpbm, QOI, TGA, TIFF and JP2. The last two use
registered readers. HEIC still needs explicit opt-in. A second sweep
over the 300 existing JPEG XL fixtures opened 299 headers. All 239
recommended previews rendered, selecting the last displayed frame for
animations. The rest needed an HDR choice (58), native channels (one)
or an alpha selection (one). The invalid combined shift was rejected.
Two VarDCT photos and one filtered Modular file also passed in a
standalone browser. Limiting their decoders to 256 MiB suppressed all
three suggestions and explained the required storage.

Each of thirteen larger inputs ran in two fresh Node 26.15 processes.
The warm process previewed once and ran garbage collection before
repeating. Each decoded output had the same pixel hash in both
processes. The table shows process peak RSS in MiB, including the warmup.
These are local measurements, without a time or memory threshold in CI.

| Input | Cold | Warm |
| --- | ---: | ---: |
| Generated 3,840 × 2,160 RGB PNG | 118.3 | 122.9 |
| Tundra 12 MP JPEG | 108.6 | 114.2 |
| Tundra 12 MP progressive JPEG | 112.4 | 115.1 |
| Old Faithful 24 MP JPEG | 133.4 | 140.6 |
| Generated 48 MP JPEG / PNG | 101.6 / 125.1 | 105.2 / 127.4 |
| Generated 100 MP JPEG / PNG | 102.4 / 134.3 | 108.6 / 140.0 |

The 100 MP PNG used a 512 MiB override for the measurements above.
It now previews with the 512 MiB default. An 8,192 × 8,192 RGBA PNG
also produced a 512 × 512 preview with defaults. Its 8-bit samples
and row filters need 268,443,648 bytes. An explicit 256 MiB limit
still rejects it, even for a crop. The other inputs, including 12 MP
BMP, TIFF, RGBA PNG and both WebP modes, used defaults. The installed
CLI produced and reused seven thumbnails with a contact sheet.
The user-facing demo folder has 23 different inputs.

To exercise the compressed input limit, a separate generated 8,000 ×
6,000 RGB noise pattern occupied 144,000,017 bytes as PPM. The existing
libjxl 0.12 development tool encoded it as 161,388,188 bytes with
`cjxl --distance=0 --effort=1 --modular=1 --num_threads=0`. The packed
Node and plain browser APIs previewed both files at 480 × 360. Both
rejected an explicit 128 MiB input limit. Node returned the 768 original
bytes in the 16 × 16 RGB crop at (144,81) for both formats. The largest
read in either full preview was 262,144 bytes. These disposable inputs
and the independent encoder stay out of the package and CI.

### Website and test cost

Inspection starts from one homepage link. The link top was 495 px at
1,366 px wide and 438 px at 390 px wide. Opening the homepage fetched
no inspector code. The browser journey covered 320, 390, 768, 1,366
and 1,440 px widths, file selection, copying JSON and running the
inspection-only code. Local files triggered no upload. The built site
also previewed the 48 MP PNG and JPEG and the 100 MP JPEG.

Cold Chromium, with the same Old Faithful file selected locally, gave
these JavaScript totals. Gzip uses level 9 on each distinct file. Byte
counts exclude source maps and non-JavaScript assets.

| Step | Requests before / after | Raw bytes before / after | Gzip bytes before / after |
| --- | ---: | ---: | ---: |
| Open the inspector | 10 / 10 | 224,652 / 227,749 | 73,835 / 75,032 |
| First JPEG preview, additional | 41 / 33 | 515,608 / 476,053 | 178,266 / 161,747 |

JPEG and PNG loaded no JPEG XL scripts. The separate ordinary JPEG
worker measured 232,344 bytes (84,121 gzip), up 24 bytes (11 gzip)
after the default limit changes. Five new workers gave median startup
18.9 ms and thumbnail time 94.7 ms. Each output was 35,236 bytes.

The comparison starts at `c23c3d1e`. Four alternating pairs on the same
four CPUs, after a warmup per build, gave a median of 3.84 s before
and 4.41 s after for the inspection, scan, bomb and GSF suites together.
One Vitest worker ran
29 then 32 tests. CPU time went from 5.04 to 5.80 s. Three paired runs
of the same three Chromium tests with one worker gave medians of 6.37
and 6.74 s. These local estimates do not measure hosted runner minutes.

### WebKit cursor

The earlier corpus pin was `87484ecb`. At phone width the last keyboard
step scrolled the image. WebKit delivered a primary pointer move about
100 ms later at the unchanged screen position (350,461). The old handler
replaced the cursor at X=9.5 with an outside position. Holding a pending
pointer update also reproduced the stale coordinate seen on desktop.
The hosted logs alone cannot establish the event order on that runner.

The fix updates the keyboard coordinates before scrolling and keeps
them until the pointer moves or a button is pressed.
The regression checks the coordinates before and after a stationary
event, another arrow key and an actual pointer move. The two affected
tests passed 12 times in total with two WebKit workers on four CPUs.
All six registered tests passed on each of three complete WebKit runs.
The corpus uses its original two-worker command on all three engines.
All 108 site tests passed locally in this configuration. Python reopened
each browser's Raman and Leica downloads and checked the values and masks.

The pinned comparison passed 65 Python tests, four evaluation tests,
eight offline cases, 29 full cases, 16 registered cases and 15 export
experiments. The library and Python agreed on the measurements. All
three Lab consumers resolved to the CLI's compiled tree in a temporary
copy. A 64 MiB file stayed review-only without its full checksum. After
`scan --strict`, cancelling that file preserved the open specimen.
Save the inventory as `inventory.json` for the Lab file picker.

### 1. Resource limits

- [x] **R1.01** Reproduce the 4K PNG failure in the installed package and a browser.
- [x] **R1.02** Give ordinary previews 512 MiB with consistent pixel and decode limits.
- [x] **R1.03** Exercise 4K, 12 MP, 24 MP and larger images outside CI.
- [x] **R1.04** Check library, browser, website, CLI and numerical reader defaults.
- [x] **R1.05** Trace pixel, byte, read, file, dimension, collection and per-reader limits.
- [x] **R1.06** Resolve conflicting defaults without increasing unrelated limits.
- [x] **R1.07** Use levels or bounded reads on large scientific planes and stacks.
- [x] **R1.08** Honor smaller caller budgets and preserve streamed paths.
- [x] **R1.09** Keep allocation, decompression and malformed-input guards.
- [x] **R1.10** Separate ordinary preview capacity from numerical and Lambda working sets.
- [x] **R1.11** Avoid recommendations that exceed known limits.
- [x] **R1.12** Explain the limiting resource and give a useful recovery.
- [x] **R1.13** Document the defaults, rationale and overrides together.

### 2. Ordinary formats

- [x] **R2.01** Detect and preview JPEG XL.
- [x] **R2.02** Cover both raw JPEG XL and containers.
- [x] **R2.03** Use the existing first-party JPEG XL inspection and codec functions.
- [x] **R2.04** Report dimensions, depth, orientation, channels, alpha, animation and operations.
- [x] **R2.05** Check still images and available frame selection.
- [x] **R2.06** Exercise browser, Node, CLI, scan, contact sheet and site paths.
- [x] **R2.07** Keep JPEG XL lazy for ordinary JPEG and PNG.
- [x] **R2.08** Connect an existing credited JPEG XL example.
- [x] **R2.09** Compare the rest of the ordinary codec list with discovery and correct omissions.
- [x] **R2.10** Keep HEIC experimental and explicit.
- [x] **R2.11** Extend existing focused tests with small fixtures.

### 3. Browser API and documentation

- [x] **R3.01** Put the browser example after the first ordinary example.
- [x] **R3.02** Use a heading that describes inspecting an unknown file.
- [x] **R3.03** Keep the example short and run it.
- [x] **R3.04** Handle file selection and cancellation.
- [x] **R3.05** Explain automatic identification, metadata, dimensions, native datasets and local processing.
- [x] **R3.06** Link the interactive inspector directly.
- [x] **R3.07** Point to the Node and CLI equivalents.
- [x] **R3.08** Explain the six inspection calls together.
- [x] **R3.09** Update the agent guide and llms.txt.
- [x] **R3.10** Keep the opening of the README and the examples from #111.
- [x] **R3.11** Distinguish the local build from the published version.

### 4. Homepage

- [x] **R4.01** Add a clear inspector action near the top.
- [x] **R4.02** Check its initial desktop and mobile placement.
- [x] **R4.03** Choose a link or a drop area based on the rendered layout.
- [x] **R4.04** Preserve Old Faithful, HeLa and the browser introduction.
- [x] **R4.05** Keep one clear route into the inspector.
- [x] **R4.06** State that files stay on the device.
- [x] **R4.07** Verify lazy loading on the homepage.
- [x] **R4.08** Open a local file from the homepage journey and run the copied JavaScript.
- [x] **R4.09** Inspect and refine desktop and mobile screenshots.

### 5. Inspector

- [x] **R5.01** Show metadata and available operations near the preview.
- [x] **R5.02** Copy the inspection JSON.
- [x] **R5.03** Copy minimal inspection code separately.
- [x] **R5.04** Exercise browser snippets with an actual file picker.
- [x] **R5.05** Check copied selections after changing dataset, band and frame.
- [x] **R5.06** Test large local files, unsupported data and missing companions.
- [x] **R5.07** Measure cold JavaScript requests and bytes before and after.
- [x] **R5.08** Recheck all five examples, credits, local requests, cancellation and responsiveness.

### 6. CI and review

- [x] **R6.01** Trace WebKit cursor changes under pointer, scroll and keyboard input.
- [x] **R6.02** Fix the behavior or event synchronization in the companion site.
- [x] **R6.03** Pin the corpus to an immutable revision containing the correction.
- [x] **R6.04** Keep the coordinate assertions and all three engines.
- [x] **R6.05** Check branch rules, required checks, review threads and CodeQL.
- [x] **R6.06** Check LabViewer CI and leave the green branch unchanged.

### 7. CI cost

- [x] **R7.01** Keep the existing jobs, matrices, dependencies and network inputs.
- [x] **R7.02** Extend small tests in place.
- [x] **R7.03** Keep heavy inputs and searches outside routine CI.
- [x] **R7.04** Run large-image trials locally.
- [x] **R7.05** Review new tests for duplication and complexity.
- [x] **R7.06** Retain numerical, resource and regression checks.
- [x] **R7.07** Measure the incremental test cost.
- [x] **R7.08** Review the local batch together before any further pushes.

### 8. Final review

- [x] **R8.01** Install the finished npm archive in a clean consumer.
- [x] **R8.02** Recheck large PNG, photographs, JPEG XL and other ordinary formats there.
- [x] **R8.03** Run the browser API in a standalone application.
- [x] **R8.04** Recheck HeLa, apple, Leica and Velox values.
- [x] **R8.05** Run the affected repository checks.
- [x] **R8.06** Review the rendered README and built site at two widths.
- [x] **R8.07** Capture the revised homepage and inspector.
- [x] **R8.08** Update this review record and the related guides.
- [x] **R8.09** Inspect the final diffs and file lists against the three bases.
