# Tasks with answers that a person can check

This folder has 24 tasks for coding agents. Each task asks for values and for the place of each value in the file: the page and a box,
or the column and row of a sample, with a small picture of that place. A script then checks every value and every place.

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

The second command makes the files of all 24 tasks, about 27 MB in a little more than a minute, and writes each task into a folder of its
own. A folder holds the files and `TASK.md`. Give the folder to an agent with the text of `TASK.md`, and score what it wrote:

```sh
node benchmark/evidence/cli.ts score fans /path/to/tasks/fans
```

```text
fans right: 9 parts are right
```

The exit code is 0 for `right`, 1 for every other verdict and 2 when the script itself failed. `--json` prints an object with the number of
parts for each verdict and all problems.

To check the scorer, run the practice answers. There are 400: a good answer to each task in two forms, and bad ones such as a
wrong value, a right value with a wrong place, an invented value, a box around a whole column, a picture of the whole page, or the place of
another device. The command takes about three minutes and fails when an answer gets another verdict than it should:

```sh
node benchmark/evidence/cli.ts practice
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

The scorer never uses PureJsImage. The true values come from the scripts in `make/`. For documents, each file is written twice, and the
second copy has a color of its own behind each value. The colored parts of that copy, drawn with Poppler, are the true boxes. For measured
data, the values come from Python with NumPy and SciPy. The good practice answers read the same files with other code: `pdftotext` for the
documents and the small readers in `read.ts` for the data.

## Which files you get

The files are not in git, only the scripts that make them. All devices, laboratories, shops and numbers are invented. `hashes.json` has the
SHA-256 of every file and the versions of the programs that made them. With other versions the bytes can differ. The command then stops and
says which versions are different. Add `--other-versions` to go on. The true values come from the same run, so the tasks still work, but do not
mix results from different files. After a change to a script, look at the files and run `node benchmark/evidence/cli.ts hashes`.

Ubuntu lets Ghostscript write temporary files in `/tmp` only, so this one program uses `/tmp`.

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
