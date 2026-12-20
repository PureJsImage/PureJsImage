# Real scientific demos

Reproduce one measurement from an instrument file, see its source and try the same
operation on a local file. Keep generated examples for controlled comparisons.

## Starting points

| Repository | Base on main | Working branch |
| --- | --- | --- |
| PureJsImage | f83991d49e5a88ede623edeab7f0d4ecf0045f29 | codex/real-scientific-demos |
| PureJsImage-corpus | 03dfd93767c9af2b0022bf9def5760f4f571562a | codex/real-scientific-demos |
| PureJsImage-LabViewer | bcc542d18d255ea58454bbab0b78a8bb10b35832 | Review after the site works |

Push the scoped branches for review. Leave pull requests and issue submissions to the maintainer. The library checkout and npm both report 0.28.0. Check the
recipes against the installed release. Leave releases and deployment separate.

## Work list

- [x] M1 Record the scope and revisions.
- [x] M2–M3 Trace current defaults, controls, deep links, downloads, workers and tests.
- [ ] M4–M5 Verify the first small real file in a browser, then five interactions across at least four families.
- [ ] R1–R7 Check rights, metadata, credits, hashes and independent measurements. Regenerate the derivatives from pinned inputs and validate the external cases.
- [ ] A–E Check the five main interactions below, including the full source workflows.
- [ ] F1–F6 Check registration evidence and preserve the local Allende workflow and practice controls.
- [ ] G1–G5 Review FITS, Raman, other spectral sources, native MIB and aligned acquisitions.
- [ ] W1–W4 Check discovery, accessibility, state resets, errors, transfers and published recipes.
- [ ] W5–W6 Review LabViewer and record three measured claims and a recommended first demo.
- [ ] H1–H6 Check existing requests and prepare remaining drafts privately.
- [ ] V1–V5 Review the built site on desktop and phone, test offline builds and package contents, validate both repositories and record the local handoff.

## Sample decisions

| Sample | Intended route | First action | State |
| --- | --- | --- | --- |
| HeLa GSF | /scientific/ | Compare two heights | Render verified locally |
| Apple ENVI | /scientific/?sample=apple | Compare two bands | Input verified locally |
| Project007 LIF | /scientific/ome-zarr-writing/ | Convert and reopen a stack | Pending |
| StarDist signal and mask | /scientific/patches/ | Check a nucleus across a seam | Pending |
| StarDist foreground | /scientific/ | Compare two classes | Optional |
| Kozlík SPD + SPC | /scientific/edax/ | Sum a detector window | Pending |
| Apollo 79221 BCF | /scientific/eds/ | Inspect the image and aggregate | Pending |
| Jurassic BCF | /scientific/registered/ | Check for complete spatial spectra | External review |
| Ti–Nb/TiC and silica EMD | /scientific/registered/ | Check acquisition geometry | External review |
| Allende 69-G | /scientific/registered/ | Run the local pair | External review |
| Pillars of Creation | /scientific/?sample=eagle | Inspect a native FITS pixel | Pending |
| Wood Raman | /scientific/raman/ | Compare peak windows | Preserve |
| Ceria WDF | /scientific/raman/ | Verify a second ratio | Optional |
| Halsvuori ENVI | /scientific/ | Compare bands | Fallback for apple |
| Merlin MIB | /4d-stem/ | Check a diffraction pattern | External search |

Start with the [explorer sources](../docs-astro/public/demo-data/scientific/SOURCES.md),
[registered measurements](registered-scientific-measurements.md) and
[local pair guide](measurement-registered.md). Next, compare two pinned measurements and test switching samples.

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

## Verification in progress

- The HeLa ZIP range includes a 139-byte header and 246,922 compressed bytes.
  The exact range stops before the next member. The GSF declares metres.
  Direct float32 reads give a 141.5967 nm span. Chrome rendered the 300 × 300 grid.
- The apple pair matches the corpus hashes. Its smallest sample is negative.
  The ENVI header gives channel centers without a unit.
- Raw checks reproduced the Leica green values, all 1,100 alloy totals and 209
  manual labels. Browser checks are still pending.
- Keep Allende external. The Illinois citation instructions do not establish
  permission to redistribute the source image and map. The local 0.28.0
  workflow reproduced 94,393 counts across 313 detector pixels.
