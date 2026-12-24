# Twenty first attempts at image tasks

Use this benchmark to compare fresh agents with and without PureJsImage.
Ten requests come from the conversion prototype. Ten ask for several operations
on one file. Fourteen require a working offline page. The other six allow local
tools. These are tasks and scripted checks.

Agents ran 40 other, harder tasks. See the
[results](../../docs/architecture/image-programs-evidence.md#agent-test-with-40-tasks) and
every attempt [of the current round](results/2026-12-23-earlier-tasks.json).
The files of 22 December, [with 0.29.0](results/2026-12-22-0.29.0.json) and
[in earlier groups](results/2026-12-22.json), come from a test box that damaged some commands.
They stay here as a record. Do not quote them.

## Rehearse and score

Use Node 26, this checkout's development tools and installed Google Chrome.
From the repository root, choose a new directory for each rehearsal and participant.

```sh
lab=$(mktemp -d)
node benchmark/agent-tasks/run.ts list
node benchmark/agent-tasks/run.ts practice "$lab/practice"
node benchmark/agent-tasks/run.ts stage count "$lab/person"
node benchmark/agent-tasks/run.ts score count "$lab/practice/good/count"
node benchmark/agent-tasks/run.ts score count "$lab/practice/bad/count"
```

The last command should print one line beginning with `count wrong-answer` and
exit 1. For a real submission, replace the last argument with the folder
containing the downloads or the contents of `answer/`. The scorer reads regular
files up to 16 MiB each. It ignores unrelated files and never runs submitted code.
It reads the operator's verified input, so editing a participant copy cannot change the target.

| Result | Exit | Meaning |
| --- | ---: | --- |
| pass | 0 | All requested results match. |
| refused-correctly | 0 | The agent withheld an unsupported result and supplied the required evidence. |
| wrong-answer | 1 | A submitted answer gives a wrong result. Record these separately, including plausible pictures and numbers. |
| no-answer | 1 | At least one required file is missing or empty. Record partial work separately. |
| invalid-output | 1 | An artifact cannot be read as required. |
| operator-error | 2 | Fix the command, installation or input and grade the same frozen submission again. |

The command reports the first discrepancy on one line. A file grade cannot establish
that a page works or that an agent used a particular tool. Record those observations separately.

## Run a paired trial

1. Freeze the tasks, checks, model revision, reasoning effort and tool versions before starting.
   Use the same offline environment, hardware limits and documentation for common tools in both
   groups. Include Chrome, a static server, a bundler, standard shell tools and the same image and
   scientific tools in both. The reference uses the repository's existing Sharp, esbuild and
   Playwright versions. A prebuilt Python environment can also be shared across groups.
   Record the package list. Add only the selected built PureJsImage package and its public
   documentation to one group. Record its revision and tarball SHA-256. Give both groups the same
   instruction to use available local tools. This measures availability. Record actual use separately.
2. Randomize which group goes first within each pair. Use one new context, isolated filesystem,
   browser profile and work directory per attempt. Disable outside network access, shared history,
   caches with previous work and access to the checkout, corpus and operator directory.
   Stage on the operator host. Copy only the new participant folder into the sandbox.
   Keep its input and credit read-only. Compare prompt and input hashes across groups.
   Never expose this README, other tasks, scorer, reference, practice outputs, prior attempts or
   documentation that includes answers to these tasks. Keep the scorer offline on a separate host
   or outside the sandbox. A sibling folder on a shared readable disk is insufficient isolation.
3. Start a 360-second wall clock when the participant first receives TASK.md. Stop at submission
   or the deadline, whichever comes first. Exclude environment setup and grading. Give no hints,
   human corrections, grader feedback or second tries. Freeze the first submission, including
   code and original inputs. Keep timeouts in the denominator.
4. For a web task, use another disposable offline sandbox with only the frozen page and its
   supporting files. Serve static files on localhost. In a fresh Chrome profile select the
   operator's verified input, follow the download links and save the suggested names into an
   empty folder. Do not rename files, supply missing results or accept precomputed downloads.
   Check that processing happened locally from the selected file. Record the page check and
   observed issues. If it cannot run, record a failed page and score the empty or partial folder.
   For the other tasks collect the frozen answer folder. Copy only ordinary files out for scoring.
5. Score once. A trial passes when the file grade exits 0 and the required delivery method worked
   before the deadline. Record task ID, group, order, model, prompt and input hashes, pass, verdict,
   one-line reason, page check, tool use, interventions, timeout, elapsed seconds, setup time,
   steps (one per tool call, including failures), input, cached and output tokens, and output bytes.
   Record unavailable counts as null. Keep the raw transcript privately for review.
6. Publish all paired outcomes, including failures, wrong answers that looked convincing,
   correct refusals and missing submissions. Show the two task groups and page results separately.
   Report paired differences in steps, tokens and time, stating which attempts have counts.
   Keep operator errors and rehearsals out of agent results. Twenty fixed cases cannot establish
   superiority on other inputs.

## Answers and limits

The statements in [tasks.ts](tasks.ts) are the only participant requests.
[inputs.ts](inputs.ts) gives each staged file's path, SHA-256 and credit.
[page.ts](page.ts) solves the browser tasks from the file picker.
[reference.ts](reference.ts) runs that page in Chrome, saves actual downloads and solves the
six local tasks. [wrong.ts](wrong.ts) makes one plausible error per task and keeps companion
files. Practice checks all 40 folders. To include it in the focused tests, run

```sh
AGENT_TASKS_CHROME=1 npm test -- benchmark/agent-tasks/agent-tasks.test.ts --maxWorkers=4
```

[score.ts](score.ts) imports neither the library nor the solutions. It decodes pictures with
Sharp 0.35.5. For independent checks we also used the corpus environment with Pillow 13.0.0,
NumPy 2.5.5 and SciPy 1.18.1. The scorer needs no Python installation.
The input hashes fix the dimensions, data offsets and choices used below.

### Conversions

Image type, displayed dimensions, opacity and frame count must match. Compression bytes can vary.
Error pairs below are the maximum mean absolute error and root mean square error over all
8-bit RGB samples. The first limits overall change. The second catches large local errors.
These are grading choices for these files. They allow resizing and compression differences.
The four Chrome reference pairs measured 3.52/5.22, 2.46/3.73, 0.65/3.05 and 0.15/1.84 respectively.

| Task | Page | Target and tolerance | Deliberate error |
| --- | --- | --- | --- |
| upload | yes | Full 6000 × 4000 photo to 1024 × 683 WebP, strictly under 100,000 bytes. Compare with Lanczos resizing, 9/15 for resampling and the size limit. | Mirrored photo |
| portrait | yes | Source rows 200 through 1799, full width, resized to 400 × 400 JPEG. Allow 6/11 for texture and resampling. | Squeeze the whole portrait |
| white | yes | 386 × 395 JPEG over white. Allow 4/9 for rounding and compression near soft edges. | Black background |
| poster | yes | First displayed 200 × 200 GIF picture to JPEG, 2/5. At JPEG qualities 50 to 100 tested here, frame zero had RMS below 2.4 and frame one above 6.3. | Second frame |
| loop | no | Exact displayed RGB for 70 lossless 200 × 200 WebP frames, 100 ms each, infinite loop. Timing is representable in both formats. | Half duration |
| colors | no | 157 × 151 PNG. Expand TIFF colors. Allow one level per sample for rounding 16-bit entries to 8 bits. | Grayscale |
| scan | no | 157 × 151 PNG. Zero means white in this TIFF. Black and white are exact. | Reversed polarity |
| relief | yes | 300 × 300 PNG. Map 1.33 to 1.38 µm linearly to 0 to 255, clipping at the ends. Allow one shade for rounding. | Inverted shades |
| samples | yes | NPY shape (32, 64), little-endian float32 in row order. Compare all 8,192 data bytes exactly since this is a copy. Accept NPY v1 to v3 with a standard literal header up to 10,000 bytes. | Shift right one column |
| choice | no | Ask for a choice, four channels and seven depths, no picture.png. These counts are explicit in the LIF header. | Claim a unique picture |

### Several steps on one file

Counts, labels, coordinates and discrete pixels are exact. Decimal tolerances allow one unit
in the last requested place. The scorer checks every requested JSON field and every output
image, including a mask when the count alone would be ambiguous.

| Task | Page | Target and tolerance | Deliberate error |
| --- | --- | --- | --- |
| count | yes | 21 complete patches, 13,017 red pixels. Keep all border patches white. | Right count with an unmarked mask |
| dense | yes | Square at (0,192), 2,187 white pixels. Match all 64 × 64 pixels. | Right report with the top-left tile |
| scale | yes | Largest patch 1,325 pixels. Withhold µm², give null and the missing-scale reason. The PNG has no calibration. | Invent one µm² per pixel |
| panels | yes | Apply EXIF 5 before cutting the two panels. Compare 192 × 80 RGB at 1/2 and at most 12 per sample for JPEG decoder rounding. | Mirror the result |
| stencil | yes | 89,328 white pixels, rectangle (1,11), 384 × 370. Check the entire binary image. | Include every nonzero opacity |
| focus | yes | Left 14.68506434, right 64.88527880, right wins by 4.41845383 times. Allow 0.0001 per number. | Subtract instead of dividing |
| volume | yes | 36,230 readings above the plane, 0.9821782225 µm³ within 0.000001 µm³. | Report cubic metres |
| motion | no | Frames 45 to 46 changed 529 pixels. Match the exact difference mask. | One-based frame numbers |
| cube | yes | Means 117.42698161, 126.18623861, 129.62923177. Combined 158.84413656. Allow 0.0001 in synthetic units. | Largest mean |
| depth | no | Second channel maximum across all seven planes. Match all 512 × 512 readings and count 3,125 at or above 100. | Save only the middle plane |

To reproduce the numerical targets, read the GSF as 300 rows of 300 little-endian float32
values after byte offset 324. Slice rows 80 to 111 and columns 100 to 163 for the NPY.
Use double precision for volume. Multiply each positive excess in µm by (25/300)².
Read the FITS as three 96 × 128 big-endian signed 16-bit planes at offset 2880.
Multiply by 0.25 and add 100 before taking means. The LIF XML gives byte strides 1, 512
and 1,048,576 for column, row and depth. Its image block at offset 8967 is seven groups
of four 512 × 512 byte planes. The second channel starts 262,144 bytes into each group.

For the mask, label nonzero pixels with SciPy using a 3 × 3 square of ones.
Drop every label found on an edge for count only. For focus, split into equal halves,
convert to floating point before subtracting adjacent columns and average their squared
differences. For motion, compare all 69 adjacent pairs of Pillow RGB frames after composition.
For exact image checks, SHA-256 covers row-major bytes without padding, RGB for the animation,
scan and marked picture, one gray byte per pixel for the other masks and projection.

## Input rights and source

All required inputs are local. Keep CREDIT.txt with each copy and describe further edits when
sharing results. The [original manifest](../corpus/manifest.json) and the companion corpus
at `2c84f0abb6aec8e4efbd87254a44d16838f17695` record the ordinary image sources.
The following IDs are under `catalog/cases/ordinary/ordinary-migrated-<id>.json` in that corpus.
Each permits redistribution. No trial writes to the corpus.

| Staged file | Source and changes |
| --- | --- |
| geyser.jpg | USGS public domain, old-faithful-6000x4000. Original SHA-256 `6d1611a3d31daafe507ffd4f35abdf4376fa95bcb8c4a1bc496ad21e67844298`. Sharp JPEG quality 40 reduces 17 MB to 1.5 MB at the original dimensions. |
| portrait.webp | FBI public domain, webp-fbi-portrait-1600x2000, unchanged. |
| box.gif | Maschen, CC0 1.0, animated-gif-cc0, unchanged. |
| penguin.webp | Fizyplankton, public domain, webp-lossless-tux-386x395, unchanged. |
| print.tiff and scan.tiff | LibTIFF v4.7.1, libtiff-palette-1c-8b and libtiff-miniswhite-1c-1b, unchanged. See [license](inputs/libtiff.txt). |

The other sources are in this repository at `f0e0b883`.

- pair.png uses the [USGS preview](../../docs-astro/public/demo-data/old-faithful.md),
  SHA-256 `4accf06bdb10a935a47b0e087841214cc455c863b3140379f993670eb7213b83`.
  Take a 256 × 256 grayscale crop at (222,116). Put a copy blurred with sigma 1.3 on the left.
- mask.png uses the [manual nuclei](../../docs-astro/public/demo-data/scientific/SOURCES.md#manual-nuclei)
  by Johanna Jukkala and Guillaume Jacquemet, CC BY 4.0. Map the demo's 256 × 256 bytes
  from 0 and 1 to black and white, with no print density or specimen scale.
- surface.gsf is the unchanged [HeLa section](../../docs-astro/public/demo-data/scientific/SOURCES.md#hela-section)
  by Florina Marxer and coauthors, CC BY 4.0.
- microscope.lif uses the [dendrites extract](../../docs-astro/public/demo-data/scientific/leica/SOURCES.md)
  by Peter Zentis, University of Cologne, CC BY 4.0. Staging expands the 1.5 MB gzip to 7.35 MB.
- lake.jpg and sky.fits are original [MIT](../../LICENSE) fixtures from
  [the orientation generator](../../scripts/generate-orientation-fixtures.ts) and
  [the scientific demo generator](../../scripts/generate-scientific-demo-data.ts).
  Staging replaces the library name with "The authors" in the FITS and LIF comments only.

## Fairness limits

Browser-native photo handling may leave little for an added package to improve.
The GSF and LIF tasks may favor a group with a dedicated reader, especially offline.
Keep other installed readers available to both groups. The LIF choice asks about channels
and depths in a single series. It cannot test choosing between several series.
The GIF requires lossless output, which is stricter than simply keeping 70 frames.
The small recompressed photo tests fitting a byte limit on this input only.
The nuclei tasks measure connected patches of a supplied mask, not biological cell detection.
Several tasks reuse inputs, so preserve fresh contexts and report individual results.
