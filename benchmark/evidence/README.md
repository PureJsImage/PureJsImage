# Tasks with answers that a person can check

This folder has 32 tasks for coding agents. Each task asks for values and where to check them.
Some ask for a picture of a reading or a photo, others for a page, a file or a spectrum.
A script checks the answers against the files given to the agent.

The tasks answer one question: can an agent give a person an answer that the person can check? A right value with a wrong place counts as
wrong. A value that the files do not hold must be reported as a gap. An invented value is the worst result and is counted on its own.

`run.ts` in this folder is an older benchmark of the execution reports of the library (`npm run bench:evidence`). It has nothing to do
with these tasks. The command line of the tasks is `cli.ts`.

## Run it

You need Linux with Node.js 22 or later, Google Chrome, Ghostscript, Poppler (`pdftoppm`, `pdftotext`, `pdfinfo`) and Python 3 with NumPy,
SciPy, Pillow and ReportLab. Install the packages of this repository with `npm ci`. Then:

```sh
node benchmark/evidence/cli.ts list
node benchmark/evidence/cli.ts stage all /path/to/tasks
```

The second command makes one folder per task. Use `stage longer` in place of `stage all` for just the eight tasks
from `standby` through `scans`. Those eight took about 25 seconds to build and use 13 MB.
Give the agent its folder and the text of `TASK.md`. Make Tesseract and a way to see pictures available to both groups.
Score what the agent wrote with this command for `fans` or the same command with another task name and folder.

```sh
node benchmark/evidence/cli.ts score fans /path/to/tasks/fans
```

```text
fans right: 9 parts are right
```

The exit code is 0 for `right`, 1 for every other verdict and 2 when the script itself failed. `--json` prints an object with the number of
parts for each verdict and all problems. In `items`, `expected` counts entries in the true answer list. `found` counts
those returned with the right values, even if the proof fails. `false` counts distinct items with false claims
and `wrongPlace` counts items with a wrong location. See `counts` for missing gaps and failed evidence.
For `standby`, `7.7` and `"7.70"` agree. `changedDigits` lists differences from the printed form separately.

Run the practice answers in two parts, starting at 0. Each part fails if a verdict differs from the expected one.
Add `--only longer` to each command to check the 74 answers for the eight longer tasks.
These include two good answers per task, a missing item, a false item, a wrong place, an invented value and an empty answer.

```sh
node benchmark/evidence/cli.ts practice --shard 0/2 &
first=$!
node benchmark/evidence/cli.ts practice --shard 1/2 &
second=$!
wait "$first" && wait "$second"
```

After a change of `compare.ts`, which decides whether a picture shows the right place, try its limits with about 700 true pictures and 380 of other
places. Every true one has to pass. Eight processes need about a minute:

```sh
for i in 0 1 2 3 4 5 6 7; do node benchmark/evidence/limits.ts --shard $i/8 & done; wait
```

| Setting | Use |
| --- | --- |
| `EVIDENCE_PYTHON` | another Python than `python3` |
| `EVIDENCE_CACHE` | another folder for the made files and the true values than `.cache/evidence-tasks` |
| `TMPDIR` | temporary files. Keep the path short: Chrome did not start with a path of 67 letters and did with 58 |

## The tasks

Eight tasks are easy with common tools, such as `pdftotext`, Python, ImageMagick and sharp. They are in the set so that it can show where a
library does not help.

| Task | Easy | What makes it hard |
| --- | --- | --- |
| `fans` | yes | the limit stands in a heading |
| `amplifiers` | | three reports, merged cells give the class, footnotes give the limit of each class |
| `chargers` | | two tables have the same row names, one for 230 V and one for 115 V. The limits stand in a third table |
| `transmitters` | yes | twelve reports, mW and W |
| `pumps` | | a table over two pages with one heading, one missing reading |
| `heaters` | | values crossed out and corrected, one of them without a new value |
| `drives` | | one page is turned by the page settings, one is drawn sideways |
| `lamps` | | one of five reports is a scan without stored words, with a stain over a value |
| `forty-reports` | | 40 files from three laboratories, one without the value, one damaged file |
| `editions` | yes | two values differ between two editions |
| `raman-wood` | | Raman map in WDF, peak ratio with background, the spectrum of each place |
| `raman-stage` | | a WDF map stored column by column, a falling axis, places without data, positions on the stage |
| `height-region` | | height map in GSF, mean of a region, heights in metres |
| `scan-direction` | | SXM file that was recorded from the bottom to the top |
| `field-cube` | yes | ENVI cube with 64 bands, bad bands, places without data |
| `missing-samples` | yes | float TIFF with NaN and a number that stands for "no data" |
| `bead-stack` | yes | OME-TIFF with two channels and eleven slices, one bead shows in one channel only |
| `photos-saved-again` | yes | all photos were saved again, three are new |
| `photos-scaled` | yes | other sizes and formats, cut edges |
| `photos-small-change` | | a small part of two photos was changed |
| `catalog-moved` | | two PDF catalogs, products on other pages, new prices |
| `catalog-mirrored` | | one photo is mirrored by the page. Another one is stored mirrored and looks as before |
| `catalog-twins` | | two products have nearly the same photo, and one now shows the photo of the other |
| `catalog-large` | | 24 products, cropped photos, one product gone, one without a photo, one new |
| `standby` | | 120 reports, half with one limit for three loads. Find every reading over its limit and flag gaps |
| `four-labs` | | 60 reports, four sets of names and layouts. Give the excess for each failed test in watts |
| `long-list` | | 1,500 parts on 60 pages. Follow shared names and split rows to find stock below minimum |
| `new-edition` | | two 40-page catalogs from different programs. Separate changes to prices, photos and notes from moves |
| `corrected` | | 40 reports. Find the final and original values under pen strokes, stamps and patches |
| `big-map` | | 200 × 150 places in a WDF map. Give every match in CSV, count unusable places and show three spectra |
| `mixed-folder` | | 80 reports, nameplates, micrographs and damaged files. Check the device and rating in each |
| `scans` | | 30 gray and black and white pages. Read one cell even when the page is tilted or sideways, and report gaps |

## What the scorer checks

The verdict of an answer is the worst verdict of its parts, in this order:

| Verdict | Meaning |
| --- | --- |
| `unreadable` | `answer.json` is missing or not in the form that the task prints, or gives a value twice |
| `invented` | an item that the files do not have, or a value where the files have none |
| `wrong-value` | a wrong number, unit or item, or a gap that is none |
| `missing` | a value, an item or a gap is not there |
| `wrong-place` | the file, page, box, sample or region is wrong |
| `no-evidence` | the picture or table is missing or shows something else |
| `right` | everything is right |

- A box around a printed value has to cover it. It may take in the row of the value, but not the rows above and below. A box around a photo
  has to frame it.
- The picture is compared with the page as Poppler draws it. It has to look like the box, and the value in it like the true value. It may
  not look more like another place of the page or like the place of another value.
- A picture of measured data is compared with the true samples. It has to agree with them better than with the samples up to three steps
  away.
- Files are compared with the ones that were given out. A changed copy in the folder of the agent has no effect, and links are not followed.

The scorer never uses PureJsImage. The scripts in `make/` record the answers outside the task folders.
They locate words and photos by drawing a second copy with colored marks or by using the positions on the page.
The practice answers use `pdftotext` for printed readings and the readers in `read.ts` for measured data.
For `big-map`, the scorer checks the CSV against the full grid. It rejects repeated coordinates,
counts a ratio at an unusable place as invented and checks every channel in each requested spectrum.

## Which files you get

Git holds the scripts that make the files. All devices, laboratories, shops and numbers are invented.
`hashes.json` for the original 24 tasks and `longer-hashes.json` for the other eight give the SHA-256 of every file
and the versions of the programs that made them. With other versions the bytes can differ.
The command then stops and says which versions are different. Add `--other-versions` to go on. The true values come from the same run, so the tasks still work, but do not
mix results from different files. After a change to a script, look at the files and run `node benchmark/evidence/cli.ts hashes`.

The original tasks that write PDFs with Ghostscript use `/tmp` for its scratch files on Ubuntu. The eight longer tasks use `TMPDIR` throughout.

## Compare two groups of agents fairly

- Give both groups the same text. The only difference is the library in the folder and one line about it in the notes of the project.
- Run the agent in a closed box: it can read the system folders and its own folder, writes only in its own folder and has no network. The
  truth is in `.cache/evidence-tasks` of this repository, so the agent must not see the repository. Test the box before the first run with
  files that hold random words outside of it.
- Read the first answers of each kind yourself, and compare them with the problems that `--json` lists. A task that is not clear, or a file
  that is not valid, looks like a mistake of the agent.
- Both groups use the tools of the machine and not a pinned image. That makes a run harder to repeat on another machine, so write down the
  versions of the tools that the agents can start.

## Sources

The photos are parts of pictures that are in this repository already. They are in the public domain, have no known restrictions or are CC0.
`wood.wdf` and `cell.gsf` are CC BY 4.0 and `scan.sxm` is Apache-2.0. Every folder with such a file has a `CREDIT.txt` with the names and
links.
