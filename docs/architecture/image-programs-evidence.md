# Evidence for the image programs design

This page supports [Image programs](image-programs.md). It lists the defects found, the
measurements behind each decision and what was not tested. The prototypes ran on `ffca0054` on 21 December
2026, on one shared Linux machine with Node.js 26.

"Checked" means that a second run by someone other than the first tester repeated the result.
"Reported" means one prototype agent measured it and it was not repeated. Counts and pixel
comparisons are exact. Times moved by 10% to 30% while other work ran, so trust the ratios.

## Defects

All were found on the merged code. M0 fixes every row that names it.

| # | Defect | Where | Released | Status | Fix in |
| ---: | --- | --- | --- | --- | --- |
| 1 | The Radiance HDR writer makes files that no reader can open. A literal packet can pass 128 samples. 24 of 40 real photos | `src/codecs/hdr-pixels.ts`, near line 352 | Since 0.10.0 | Checked, 5 of 9 photos | M0 |
| 2 | Color JPEG decodes about half a level dark. 200, 100, 50 gives 199, 99, 49. libjpeg-turbo gives the exact values. A test locks the error in | `src/codecs/jpeg-baseline.ts:1952`, `wasm/jpeg-decoder/src/lib.rs:1787` and `1923`, `tests/jpeg-ycbcr.test.ts` | Yes | Checked | M0 |
| 3 | DM3 and DM4 pictures of type 23 come out fully transparent from the command that `inspect` prints. An unused byte is read as alpha | DigitalMicrograph reader | Reader yes, `inspect` no | Checked, 12 of 12. Reported 55 of 55 | M0 |
| 4 | Maps stored south to north are drawn upside down. The NOAA `sst.day.mean.1981.nc` file correlates with GDAL at 1.0 only after a flip | NetCDF and GRIB display | Yes | Checked on one. Reported 17 | M0 |
| 5 | A 4,096 x 4,096 16-bit file in FITS or NPY fails `blur`, `threshold` and `objects` on the read limit. One row is one read | FITS and NPY readers | Blocks no | Checked | M0 |
| 6 | A TIFF stored as one strip is read 14 to 18 times over, and fails on the 512 MiB limit at 25 MB | TIFF region reads | Blocks no | Checked | M0 |
| 7 | TIFF samples are copied one at a time | `writeRawSample`, `src/codecs/tiff-read.ts` | Yes | Checked. SCN region 2.4 to 1.2 s, Landsat 0.64 to 0.36 s, same SHA-256 | M0 |
| 8 | PNG files with 10,000 chunks or more report their size and then refuse to decode | `src/codecs/png-metadata.ts:484` | Yes | Checked with 10,992 chunks | M0 |
| 9 | Opening a PNG reads every chunk header. A 53 MB file needs 12,941 reads | PNG decoder | Yes | Reported | M0 |
| 10 | A long GDAL text tag uses up the 64 KiB metadata budget, and the map position is then dropped. Seen on MODIS files | TIFF reader | Yes | Checked. GDAL reads 231.66 m pixels, `inspect` reports an index | M0 |
| 11 | CZI pixel size is in the file (0.181 µm) and is not reported | CZI reader | Yes | Checked | M0 |
| 12 | An N5 `attributes.json` opened alone gives an image of zeros | N5 reader | Yes | Checked | M0 |
| 13 | Blur turns 1.2% missing samples into 10.0% on a height model with holes | Blocks blur | No | Reported | M0 |
| 14 | `sigma` counts pixels of the pyramid level, while `region` counts full-resolution pixels | Blocks | No | Checked | M0 |
| 15 | Blur, threshold, objects and outline on 4,096 x 3,072 of a 100 MB Landsat COG stops after 17 s with a read limit error | Blocks tile reads | No | Checked | M1 |
| 16 | Several results from one chain repeat all work. `look()` alone does it twice | Blocks engine | No | Checked | M1 |
| 17 | `file()` writes a gray image as a JPEG with three channels | Blocks output | No | Reported | M0 |
| 18 | Raising `maxWorkingBytes` from 31 to 32 MiB can make a program fail | Tile size choice | No | Reported | M1 |
| 19 | `extract` ignores unknown options and writes big-endian NPY for some files | `src/inspect` | No | Checked | M0 |
| 20 | Blur always returns float32, so float64 and large integers lose digits without a warning | Blocks blur | No | Reported | M1 |
| 21 | WebP, TIFF, BMP, QOI and TGA output reduces 16 bits to 8 without saying so | Encoders | Yes | Reported | M2, in `changes` |
| 22 | Cut-off SVS and ND2 files get an error that does not say the file is cut off | Readers | Yes | Reported | M2 |
| 23 | 82 of 84 relative links in the packed README point to files that are not in the package | `README.md`, `package.json` | Yes | Checked, 70 of 72 by another count | M0 |
| 24 | `unpkg.com/purejsimage` serves the Node.js entry, and the browser path on jsDelivr returns 404 | `package.json` | Yes | Checked | M2 |
| 25 | `purejsimage --version` is an error | Command line | Yes | Checked | M0 |

## Pilot with new agents

Model `claude-sonnet-5-6`, Claude Code, 24 attempts, $3.35. Each shell command ran in a box with no
network and no view of the home or project folders. A page was graded by opening it in Chrome.

| Task | Plain tools | With the package | With a guide and a thin `convert` |
| --- | --- | --- | --- |
| Height map page | $0.09, 6 turns | $0.27, 16 | $0.18, 9 |
| Slide region page | $0.14, 6 | $0.23, 11 | $0.19, 9 |
| Count page | $0.07, 5 | $0.14, 7 | $0.16, 11 |
| Upload page | $0.12, 12 | $0.23, 14 | $0.21, 13 |
| JPEG 2000 page | $0.29, 15 | $0.25, 12 | $0.17, 10 |
| Stack page | $0.12, 6 | $0.17, 10 | not run |
| GIF check | $0.05, 4 | $0.05, 5 | not run |
| Area without a scale | $0.04, 7, refused | $0.04, 6, refused | not run |

All 21 answers were right. Costs, turns and the entries used were read again from the transcripts.

- The third column does not show the effect of the guide. It was written after reading the second
  column, it ran later, and three of its five runs never opened the guide.
- The plain arm solved the JPEG 2000 task with a decoder taken from the installed Firefox.
- Wrong guesses: `images.open(file).metadata()` and `lib.open(src).resize()` without `await`,
  `L(bytes).png()`, and paths into `dist`. No wrong pipeline option was found.
- One participant measured our WebP at 33.9 dB and Chrome's at 34.7 dB for similar sizes on one
  photo. This needs a proper comparison.

## Agent test with 40 tasks

Run on 22 December 2026 with `claude-sonnet-5-6` in Claude Code: 173 attempts, $48.56. The 40 tasks
are not public, so that no model learns them. Each shell command ran in a box with Node.js, common
npm packages for images, no network and 3 GB of memory. A separate script graded the files.
[Every attempt](../../benchmark/agent-tasks/results/2026-12-22.json) is listed with its result, cost,
turns and time.

"Told" means that the request ended with one line: "For images, use purejsimage and read
`node_modules/purejsimage/AGENTS.md` first" (the README for 0.28.0, which has no `AGENTS.md`).

| Group | Attempts, tasks | Right | Wrong | No answer | Mean cost | Turns | Ran our code |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Common tools | 59, 40 | 47 | 0 | 12 | $0.250 | 15.4 | - |
| With 0.28.0 | 59, 40 | 57 | 1 | 1 | $0.265 | 18.4 | 30 of 59 |
| With this branch | 25, 25 | 22 | 2 | 1 | $0.300 | 20.1 | 17 of 25 |
| The same, formats listed in `AGENTS.md` | 6, 6 | 6 | 0 | 0 | $0.239 | 17.3 | 2 of 6 |
| 0.28.0, told | 12, 12 | 11 | 0 | 1 | $0.456 | 22.2 | 12 of 12 |
| This branch, told | 12, 12 | 11 | 0 | 1 | $0.313 | 17.5 | 12 of 12 |

- With 0.28.0, agents gave a right answer in 97% of attempts. Without the package, 80%. This is a
  result of 0.28.0 and not of this branch, which ran only 25 of the tasks. The difference comes from
  formats that common tools cannot open: HEIC, JPEG XL, JPEG 2000 and old formats. On the science
  tasks and on requests that should be refused, both groups did the same.
- Agents that were told about it reached the same answers for 31% less with this branch than with
  0.28.0. It cost less in 10 of 12 tasks and was faster in 6. The median time was 95 s against 121 s.
- Agents that were not told did no better with this branch than with 0.28.0: 22 of 25 tasks against
  23.5. They used it more often, 68% against 59% of attempts on the same tasks.
- Being told about 0.28.0 made these tasks dearer, $0.456 against $0.316. Its README has 121 KB. The
  installed `AGENTS.md` has 2.5 KB. The README had 15 KB during these runs. It has about 45 KB now,
  because it got its tables back afterwards. No run used the README as it is now.
- Three answers were wrong. In the volume task, one agent with each version imported internal Zarr
  files and took big-endian numbers for little-endian ones. The third agent decoded a gain map
  without our code.
- One attempt took 22 minutes. `inspect` ignored an option that does not exist, so a loop over the
  pages of datasets never ended. It refuses unknown options now.
- No agent with the package could read one CT series, which is compressed with HTJ2K.

Changes that came from reading these attempts: format names in `AGENTS.md`, `min` and `max` as column
names, `table.column()` as a list of values, `extract()` on a session, a clearer message of `keep`,
12-bit JPEG 2000 in DICOM, and the refusal of unknown options.

Limits: one model, tasks that we wrote, and one attempt per task in the last four groups. The third
group ran 25 of the 40 tasks once, to save cost. The grader of one task was corrected after the first
run, and all attempts were graded again.

### All 40 tasks again, with a repaired test box

The box of the rounds below replaced text of the form `${name}` in the commands of the agents with nothing. This broke
scripts in 71 of 120 attempts with common tools and in 67 of 120 with 0.29.0. Both groups were hit about equally
often. Do not quote those numbers. On 23 December 2026 all 40 tasks ran again in the repaired box, twice for each group.
[Every attempt](../../benchmark/agent-tasks/results/2026-12-23-earlier-tasks.json).

| | Common tools | With 0.29.0 | With the new version |
| --- | ---: | ---: | ---: |
| Right | 63 of 80 (79%) | 76 of 80 (95%) | 78 of 80 (98%) |
| Right on the first try | 63 of 80 | 75 of 80 | 78 of 80 |
| Wrong | 3 | 2 | 2 |
| No answer | 14 | 2 | 0 |
| Cost for each right answer | $0.28 | $0.25 | $0.24 |
| Output tokens | 10.2k | 8.6k | 8.7k |
| Steps | 13.0 | 15.4 | 15.3 |
| Ran our code | - | 42 of 80 | 42 of 80 |

- The MAR345 bug and the CT slices in HTJ2K, which caused four of the five misses with 0.29.0, are fixed. The fifth
  attempt had right files and ran out of time. Its repeat was right.
- One miss with the new version imported an internal Zarr file of the package. The other never used the package.
- The groups ran at different hours on a busy computer, so their times are not compared.

### 20 new tasks: find, compare and read pictures

The same day, box and model, with 20 new tasks and two attempts for each group.
[Every attempt](../../benchmark/agent-tasks/results/2026-12-23-find-compare-read.json).

| | Common tools | Any npm package | Our package | One line in the notes | Three skills |
| --- | ---: | ---: | ---: | ---: | ---: |
| Right | 38 of 40 (95%) | 38 of 40 (95%) | 40 of 40 (100%) | 39 of 40 (98%) | 40 of 40 (100%) |
| Right on the first try | 36 of 40 | 37 of 40 | 38 of 40 | 38 of 40 | 37 of 40 |
| Wrong | 0 | 0 | 0 | 0 | 0 |
| No answer | 2 | 2 | 0 | 1 | 0 |
| Cost for each right answer | $0.30 | $0.28 | $0.29 | $0.25 | $0.26 |
| Output tokens | 10.6k | 10.2k | 9.2k | 7.2k | 6.7k |
| Steps | 20.1 | 21.0 | 21.7 | 17.0 | 20.4 |
| Ran our code | - | 0 of 40 | 12 of 40 | 39 of 40 | 38 of 40 |

- These tasks hardly separate the groups by right answers. Every failure ran out of 30 minutes. Such an attempt was
  repeated once, in every group, because the computer was busy.
- One task was solved only with our package: find five cutouts in 38 PDF reports with 1,064 pages. 5 of 6 attempts with it were
  right, and 0 of 4 without it.
- Installing the package changes little, because most agents never open it. With one line in the notes or with a
  skill they do, and they write fewer tokens.
- Agents that could install anything never chose PureJsImage. They took `sharp` most often.
- Two agents had the right groups from `findCopies` after half a minute, then searched again for each file without a
  group. The guide now says to group a folder once and to search again only for single crops.
- An empty answer still costs time. Agents that had every picture went on to look for one that is in none of the files.

### Do agents find the package with web access?

Run on 24 December 2026 with 0.30.0 on npm, the same model, box and tasks. The agent began without packages. It could
install anything from npm, and search and read the web. Nothing named PureJsImage.
[Every attempt](../../benchmark/agent-tasks/results/2026-12-24-discovery.json).

| 60 attempts at 40 tasks | |
| --- | ---: |
| Right | 59 |
| Searched the web | 2 |
| Searched npm | 6 |
| Read a page, searched the web or searched npm | 9 |
| PureJsImage appeared in a result, a text or a command | 0 |
| Installed `sharp` | 25 |
| Installed nothing | 25 |
| Cost for each right answer | $0.25 |

- Agents choose from memory. A better page or a better npm entry reaches 9 of 60 attempts at most.
- The npm search does not help yet. The same day PureJsImage was not in the first 100 results for words such as
  `image processing`, `pdf to png`, `tiff decoder`, `psd reader` and `dicom`.
- What works is a line in the notes of the project (39 of 40), or a tool that is there when the agent starts.
- One attempt ran out of time: the five cutouts in 38 PDF reports.

### All 40 tasks with 0.29.0

These numbers come from the damaged box. They stay here as a record.

Run on 22 December 2026 with the published 0.29.0 from npm, the same model, box and tasks. Each group
has three attempts at each task. The 59 attempts with common tools from the table above count again,
and 61 were added. [Every attempt](../../benchmark/agent-tasks/results/2026-12-22-0.29.0.json) and the
[page for readers](https://purejsimage.com/agent-benchmarks/) have the details.

| | Common tools | With 0.29.0 |
| --- | ---: | ---: |
| Right | 99 of 120 (83%) | 115 of 120 (96%) |
| Wrong | 0 | 2 |
| No answer | 21 | 3 |
| Mean cost | $0.25 | $0.25 |
| Cost for each right answer | $0.31 | $0.26 |
| Mean tokens, input and output | 290k | 382k |
| Mean output tokens | 11.3k | 9.4k |
| Median time | 88 s | 78 s |
| Ran our code | - | 55 of 120 |

- 0.28.0 had 57 of 59 right, 97%. 0.29.0 is not better than 0.28.0 at these tasks.
- Both wrong answers are one bug in our MAR345 reader: pixels above 65,535 were one position too early.
  It was in 0.28.0 too. It is fixed for the next version.
- The three attempts without an answer are the CT series with an HTJ2K slice.
- Agents used our code in 46% of the attempts. Nothing in the request named it.

## Accuracy on labelled nuclei

StarDist `image76`, 209 nuclei drawn by people, matched when overlap is above half. Scored twice
with separate code.

| Steps | Objects | F1 |
| --- | ---: | ---: |
| Today: blur, best single threshold | 279 | 0.56 |
| Blur, Otsu, fill, drop small, split | 213 | 0.78 |
| Blur, background, Li, fill, drop small, split | 237 | 0.86 |
| The last row in SciPy and scikit-image | 237 | 0.86 |

A simpler background in SciPy and scikit-image shows what the size limit does. The order of dropping
and splitting changes F1 by 0.005 at most.

| Drop objects under | F1, dropped before the split | F1, dropped after |
| --- | ---: | ---: |
| 30 pixels | 0.886 | 0.886 |
| 50 pixels | 0.913 | 0.917 |
| 80 pixels | 0.914 | 0.919 |

This is one image. Settings tuned on one half of it scored 0.96 and 0.83 on the other half.

## One program at several stored levels

NDPI blood smear, blur 3, threshold, objects. Checked with our own blocks.

| Level | 0 | 1 | 2 | 3 | 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Objects, length in full-resolution pixels | 218 | 217 | 180 | 100 | 17 |
| Objects, length in level pixels, as today | 218 | 99 | 44 | 15 | 1 |

The marked area stayed within 0.3% down to 1/8 size. At levels 4 and 5 the converted blur was below
0.3 level pixels, and this test left it out.

## Conversion of the whole local corpus

879 valid files, one new process each, PNG of at most 512 x 512. Reported.

| Result | Files |
| --- | ---: |
| Converted at the first try | 456 |
| Converted after one suggested choice | 312 |
| Holds only a spectrum | 48 |
| Refused with a clear code | 35 |
| "No numeric datasets", with the real reason hidden | 15 |
| Still failed after a suggestion (5 of these also hold only a spectrum) | 12 |
| Too slow, over 20 s | 1 |

No file crashed the process. The highest memory was 299 MiB, and the median 76 MiB.

## Checks made while writing the design

- **One import path.** A package with a `node` condition resolved to the Node.js file in Node.js,
  esbuild for Node.js and a Vite server build. It resolved to the portable file in esbuild for
  browsers and a Vite browser build. TypeScript accepted it in `bundler` and `nodenext` modes.
- **Functions on the root.** Adding `inspect` and `openImage` as loading functions changed a small
  JPEG app from 232,226 to 232,779 bytes in one esbuild file, 307,516 to 307,452 in Vite and not at
  all in webpack. Import time in Node.js rose by 0.3 ms. esbuild with code splitting wrote 441 files
  in place of 18, and the extra ones are not loaded.
- **`openImage` without `await`.** A 20-line version type-checks in strict mode, gives the same
  result with and without `await`, reports a missing file either way and causes no unhandled
  rejection when it is never used.

## Outside sources

Read on 21 December 2026.

- Downloads: the npm downloads API for `@silvia-odwyer/photon-node`, `sharp`, `mediabunny` and
  `purejsimage`.
- Client-side image work in WordPress: Gutenberg issue 87418.
- Vision models counting objects: arXiv 2610.27756. Finding small differences: arXiv 2605.29615.
- Cost of command line, skill and MCP for one task:
  `openrouter.ai/blog/insights/mcp-vs-cli-vs-skills`.
- Docs inside packages: `nextjs.org/docs/app/guides/ai-agents` and `nextjs.org/evals/agents-md`.
- Requests for `llms.txt`: `ahrefs.com/blog/llmstxt-study`.
- A saved pipeline that opens as an image: `gdal.org/en/stable/drivers/raster/gdalg.html`.

## One engine for every part

A throwaway engine of 634 lines ran four programs.

| Test | Result | Status |
| --- | --- | --- |
| Nuclei: table, picture and labels | 237 objects, 192 matched, F1 0.861. Table equals SciPy within 6e-14 | Checked |
| Nuclei mask before splitting, against SciPy | 0 pixels differ | Checked |
| Photo with `resize`, table and outline | 126 objects, one decode | Checked |
| The same photo mask against scikit-image | 45 of 667,000 pixels differ, because Otsu used other histogram steps. 0 differ with equal steps | Reported |
| Two Landsat dates by position, against rasterio | 0 of 3,145,728 pixels differ, missing samples included | Checked |
| View tiles against the whole result, photo | Equal on 6 of 6 levels | Checked |
| View tiles against the whole result, slide | Equal on 11 of 11 levels | Reported |
| 60 random programs, two tile sizes and a 24 MiB limit | Equal in 60, planned work equals real work in 60 | Checked |
| 24 MP photo with a 128 MiB limit | 3 decoder starts, as planned, same table and JPEG as with 512 MiB | Checked |
| 24 MP photo with a 64 MiB limit | The plan shows 65 decoder starts | Checked |
| Turned 24 MP photo | The plan shows no decoder start. The reader decoded twice | Checked |
| Engine against direct calls of the same loops | 172 and 185 ms | Checked |
| Stating the stored tile shape | JPEG 23 starts to 1, NDPI tiles 10.6 to 2.3 s | Reported |
| Chrome, Firefox and WebKit against Node.js | Same tables, pixels, tiles and JPEG bytes. PNG bytes differ, because each browser compresses in its own way | Reported |

Peak size of the process in MiB. Results that finished were the same at every limit. Reported.

| Limit | 512 MiB | 128 MiB | 64 MiB |
| --- | ---: | ---: | ---: |
| Nuclei | 194 | 174 | 186 |
| Photo with `resize` | 145 | 140 | 143 |
| Photo at 24 MP | 365 | 306 | fails while reading |
| Two Landsat dates, 3 MP | 207 | 182 | 203 |
| Two Landsat dates, 55 MP | 504 | 355 | 290 |
| View of the photo | 373 | fails after decoding | refused first |
| View of the slide | 335 | 321 | 299 |

A page that uses it starts with 100 KiB gzipped and reaches 144 to 294 KiB with codecs, in 45 to 93
files. That was measured on the same machine, so a slow network may show a longer wait. Going to the
second level of the slide took 1.6 to 4.0 s for 12 tiles, mostly in the reader.

**Blur reach.** The prototype reaches four sigma and today's blocks reach three. On an 800 x 800
crop, each equals SciPy with the same reach within 0.00001, and they differ from each other by at
most 0.03 of 255. On the full 24 MP photo with a threshold of 60, that gives 3,169 objects in place
of 3,174. Checked.

## CHECK lines

120 programs on real files of the local corpus: 60 right ones, and 60 that are wrong in the way
agents get them wrong. Whether a program is right was decided from an independent count (SciPy,
scikit-image or labels drawn by people) before any report was read. The goal was a line for at least
24 of 30 wrong programs and for at most 3 of 30 right ones.

| Limits | Programs | Wrong ones with a line | Right ones with a line |
| --- | --- | ---: | ---: |
| First limits | First 60 | 23 of 30 | 9 of 30 |
| Changed limits | First 60, used to choose them | 25 of 30 | 2 of 30 |
| Changed limits | Other 60, never used before | 29 of 30 | 4 of 30, see below |

All rows are reports of the library. The changed limits per kind, as wrong and right programs with
that line:

| Kind | First 60 | Other 60 |
| --- | ---: | ---: |
| Large objects with dents (new) | 10 and 1 | 12 and 1 |
| Marked pixels | 8 and 1 | 9 and 1 |
| Small objects | 7 and 0 | 8 and 1 |
| Missing samples | 3 and 0 | 5 and 0 |
| Largest value | 3 and 0 | 3 and 0 |
| One large object | 2 and 0 | 5 and 0 |
| Colors read as gray | 1 and 0 | 2 and 0 |
| Nothing found | 1 and 0 | 2 and 1 |
| Slices or channels | 1 and 0 | 0 and 0 |

- Of the four right programs with a line in the other 60, one gets a true alarm today. It asks for
  clouds under 240 K, but blocks still compared the stored numbers of the file and found nothing. The
  same cause made one more right program give 51% in place of 33%, without a line. Both are counted
  again when blocks apply the scale of a file.
- The other three are faint stars of a few pixels, stars on a nebula and a dark picture that is
  marked to 62%. In the first 60 they are a map with 82% water and a neuron with many arms.
- Two of the other 60 did not open at first, because the opening named an axis and a dataset in a
  form that the library does not take. The openings were corrected and the steps were not changed.
- Missed: a wrong channel (3 programs), a wrong slice (2) and a threshold that marks 38% background
  (1). A report has no sign of the first two.
- A line can name another mistake than the real one. By our own reading it names the real one in 23
  of the 25 and 25 of the 29 wrong programs.
- Counting how many samples have the largest value adds 0% to 12% to the statistics loop.

## Website checks

On 22 December 2026 we repeated the desktop test once under `heavy.lock` on the shared Linux
machine. Chrome showed the 4,000 × 3,000 tundra JPEG in a 1,440 × 900 window. Pressing the slider
and moving it 100 times gave 101 changes. We timed each change until the canvas drew its first
matching picture. The preview while moving was 480 pixels across.

| Slider | Median | 95th percentile | Worst | Pictures | Load average |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blur | 34 ms | 56 ms | 88 ms | 101 | 31.34 |
| Threshold | 39 ms | 64 ms | 103 ms | 100 | 30.21 |

The first desktop run gave medians of 31 and 38 ms and worst times of 60 and 96 ms. In the
one-core phone simulation the medians were 34 and 52 ms and the worst times were 131 and 124 ms.
**No real phone was measured.**

Six of the seven demonstrations use files already on the site. The sample menu gives credit for
each file. See [sources and licences](../../docs-astro/public/demo-data/app/SOURCES.md) for the
changes to the nuclei and satellite images.

| Demonstration | File and result |
| --- | --- |
| Open a local file and copy the code | Dropping the galaxy JPEG into the inspector gave code that opened the same file. |
| Fit a screenshot to a limit | The site's 2,400 × 1,510 screenshot became a 1,568 × 987 JPEG of 167 KB under a 250 KB limit. |
| Find bright objects | The Whirlpool Galaxy JPEG gave two cores. |
| Measure heights | The HeLa height map gave five raised objects and readings in nanometres. |
| Count nuclei | Against the BBBC039v1 labels, 123 matched, 14 were missed and 4 were extra. |
| Zoom a slide over HTTP | Left out. We had no slide on a host that serves byte ranges. The separate zoom example uses a Landsat GeoTIFF. |
| Compare vegetation | Four Landsat bands gave the change in NDVI for the same 512 × 512 pixels in June 2002 and June 2024. |

At (7, 9) in `tests/fixtures/values/packed.nc`, the stored number is −191. Applying the scale
and offset gives −191 × 0.005 + 290 = 289.045 K. The page and copied Node.js code showed each
value in turn. The point command returns both numbers. The OME-TIFF and OME-Zarr ZIP downloads
matched the files made by the copied code and commands byte for byte. We checked the stored and
measured TIFFs, the measured ZIP and successive ZIPs after `rotate`, `sharpen` and `matchColor`.
With tifffile and zarr-python, all 1,200 samples matched the reference before editing and after
a half turn, including three missing samples. Both named images in `tests/fixtures/datasets/product.nc`,
temperature and flags, also gave identical TIFFs in the browser, Node.js and the command line.

All 38 links from the built docs ran in Chrome and gave back the same program, sample and settings.
These cover 30 blocks, the opening example and seven API examples. On a cold visit to
`/playground/` built from `0603a90b`, Chrome requested 78 JavaScript files through the first picture,
including workers. They took 293,457 bytes when gzipped separately. Inline scripts added 2,778 bytes,
for **296,235 bytes** in all. The total stayed the same through the exact picture.

We checked focus at 274 tab stops across seven layouts and pages. We also looked at light and
dark screenshots at 1,440 × 900 and 390 × 844. The controls and labels fit, and the steps scroll
below the picture on the narrow screen. The build kept the inspector, converter, playground,
resize page, demo and all seven tool pages. All 17 app tests passed in each of Chromium, Firefox
and WebKit. A hostile link ran no program and fetched no file. The satellite test used the local
docs server, which served one byte for a request for byte zero. The Vite preview server returned
the whole file for that request.

## Independent audits

On 22 December 2026 two reviewers who had not written the code tested the package built from the
branch, each with their own scripts and with NumPy, SciPy, scikit-image, rasterio, GDAL, OpenSlide,
netCDF4, pydicom and tifffile as references. Every wrong answer that they found is fixed and has a
test.

| Fault found | After the fix |
| --- | --- |
| Statistics and automatic thresholds lost digits on data with a large offset. Otsu marked other pixels after adding 2^52 | The same 277 pixels and the same deviation as NumPy for seven ways of storing one image |
| Zoomed-out views of maps stored south to north were upside down | Equal to NumPy at four levels for both row orders |
| Scale bars counted full-size pixels at smaller levels | 100, 50, 25 and 13 pixels where 100, 50, 25 and 12.5 are right |
| A smaller level could give valid samples the number that marks missing ones | 8,192 of 8,192 samples stay valid in the file that lost all |
| Resized TIFF and COG files did not declare their missing samples | GDAL counts the same valid samples as the program |
| 5 of 46 returned programs did not repeat the conversion | 21 of 21 programs repeat it byte for byte |
| One screen of a resized JPEG decoded 884 rows of blocks for 327 different ones | No row twice |
| Changing a threshold ran an earlier flip again | No step before the change runs |

A last run converted 509 files of the corpus to PNG, one new process each, at most 512 x 512:

| Result | Files |
| --- | ---: |
| Converted at the first try | 244 |
| Converted after one suggested choice | 207 |
| Holds only a spectrum or single values | 21 |
| Part of a data set. The error names the main file | 36 |
| Part of a data set. The error does not name the main file | 1 |

Every file that holds a picture converted. The slowest took 13.5 s, a Sentinel-1 radar image of
130 MB. The highest memory was 278 MiB. No process crashed.

These goals are not met:

- The first download of a scientific file is over 100 KiB. See M1 in the
  [progress list](image-programs.md#progress).
- A fast fling decodes more than 10% of the tiles that it passes. See
  [counting work](image-programs.md#counting-work-during-a-fling).
- No real phone was measured.

Defect 7 is a loss of speed, not of data. Its test compares the bytes and also passes on the old
code. The times in the table of defects show the change.

## Not tested in the prototypes

- The deep zoom viewer and the playground page in Firefox and Safari, and on a real phone.
- The engine on LIF, Zarr, 64-bit samples, custom blocks and remote files.
- Extending the analysis graph in place of a new engine.
- Any program on remote files, apart from tile reads with 50 ms of added delay.
- Camera RAW, ICC accuracy and lossless JPEG XL.
- AI models reading converted pictures. The text result comes from one OCR tool.
