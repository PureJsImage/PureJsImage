# Real scientific demos

Reproduce one measurement from an instrument file, see its source and try the same
operation on a local file. Keep generated examples for controlled comparisons.

## Starting points

| Repository | Base on main | Working branch |
| --- | --- | --- |
| PureJsImage | f83991d49e5a88ede623edeab7f0d4ecf0045f29 | codex/real-scientific-demos |
| PureJsImage-corpus | 03dfd93767c9af2b0022bf9def5760f4f571562a | codex/real-scientific-demos |
| PureJsImage-LabViewer | bcc542d18d255ea58454bbab0b78a8bb10b35832 | Review after the site works |

Local review only. The library checkout and npm both report 0.28.0. Check the
recipes against the installed release. Leave releases and deployment separate.

## Work list

- [x] M1 Record the scope and revisions.
- [ ] M2–M3 Trace current defaults, controls, deep links, downloads, workers and tests.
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
| HeLa GSF | /scientific/ | Compare two heights | Pending |
| Apple ENVI | /scientific/?sample=apple | Compare two bands | Pending |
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
[local pair guide](measurement-registered.md). Next, check the HeLa and apple files.
