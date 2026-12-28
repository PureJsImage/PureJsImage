# PureJsImage command line: PDF files, pictures and measurements

## Quick Answer

Run `npx purejsimage COMMAND` in a terminal. It needs Node.js 22 or newer. It
can [find a value in a PDF, ask a folder of reports and compare two versions](#pdf-files-and-pictures).
It also inspects a scientific file, plans a measurement and saves a result
you can verify in another process.

To find a reader automatically, make a preview, extract native values or
scan a folder, follow the [image inspector guide](/docs/image-inspector/).

## PDF files and pictures

These commands print JSON, except `text`. The files stay on your computer. Save
[fans-1.pdf](/demo-data/app/cite/fans-1.pdf) and [fans-2.pdf](/demo-data/app/cite/fans-2.pdf) to try them.

```sh
npx purejsimage text fans-1.pdf --page 2
npx purejsimage cite fans-1.pdf --find 23.4 --near 'fan A high power'
npx purejsimage cite fans-1.pdf --row High --heading 'Power (W)' --near 'Fan A'
npx purejsimage compare fans-1.pdf fans-2.pdf
```

The last two need version 0.32.0 or newer.

| Command | What it does |
| --- | --- |
| `text PDF` | Prints the stored words of one page. |
| `tables PDF` | Prints [every table](https://github.com/PureJsImage/PureJsImage/blob/main/docs/tables.md) with the names of each row and column. A folder gives CSV. Needs version 0.32.0 or newer. |
| `cite PDF --find TEXT` | Finds a value and saves its picture and a [citation](/cite/). |
| `cite PDF --row NAME --heading NAME` | Gives the value that stands there. Needs version 0.32.0 or newer. |
| `cite FILE --point X,Y` | Cites a stored sample of measured data. `--measure mean` cites a mean, and `minimum` and `maximum` work too. Needs version 0.32.0 or newer. |
| `cite CITATION.json FILE` | Checks whether the place still says the same. |
| `evidence FOLDER --job JOB.json --output RESULT` | Asks all files the same questions and writes [one table](/guides/one-table-from-many-reports/). `evidence RESULT --check` checks it again. Needs version 0.32.0 or newer. |
| `compare OLD NEW` | [Compares two pictures](/compare/). With version 0.32.0 or newer, it also takes two folders or two PDF files. |

`text`, `cite` and `compare` take `--words tesseract` to [read a scanned PDF](/guides/read-scanned-pdf/)
with Tesseract, which you install yourself. `--hidden-words replace` also reads pages whose invisible
words are poor. Both need version 0.32.0 or newer.

Read `found` in the answer of `cite`. A search ends with exit code 0, also when it finds nothing. `evidence`
ends with 2 when a line needs a person, and with 1 when a value is missing or a citation does not fit.

## Install from npm

Use Node.js 22, 24 or 26 for the CLI. Use Node.js 26 for the downloadable
TypeScript examples. The following commands create a project that runs
the examples as ES modules. Start in an empty directory.

```sh
npm init -y
npm pkg set type=module
npm install --save-exact purejsimage
npm exec --offline --yes=false -- purejsimage --help
```

The help output lists commands in JSON. To [run the Raman example](#run-the-raman-example),
save [raman.wdf](/measurements/v1/raman.wdf) and [raman.json](/measurements/v1/raman.json)
in that directory. You can run the remaining commands offline.

## Install from a local tarball

If you prefer to build the package yourself, use Node.js 26 and npm in a
clean checkout of a release tag.
These commands use a POSIX shell. They create a new directory outside the
checkout and copy two small files into it.

```sh
npm ci
npm run build
work=$(mktemp -d)
npm pack --offline --ignore-scripts --pack-destination "$work"
cp tests/fixtures/scientific-containers/raman.wdf "$work"
cp examples/verified-measurements/raman.json "$work"
cd "$work"
```

If you already have the local tarball, put it in an empty directory with
[raman.wdf](/measurements/v1/raman.wdf) and
[raman.json](/measurements/v1/raman.json). Start here in that directory.

```sh
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --offline --ignore-scripts --no-audit --no-fund ./purejsimage-*.tgz
npm exec --offline --yes=false -- purejsimage --help
```

In the checkout you can also use
`npm run --silent measure -- --help` for the source or
`node dist/analysis/measurements/cli.js --help` after a build.

## Run the Raman example

Open the 920-byte map and read the `operations` list. Look for
`peak-ratio` with `available` set to `true`. The plan selects a 2 × 2
region and seven output planes. Keep the JSON plan unchanged.

```sh
npm exec --offline --yes=false -- purejsimage inspect --reader wdf --input raman.wdf
npm exec --offline --yes=false -- purejsimage plan --reader wdf --input raman.wdf \
  --request raman.json > job.json
npm exec --offline --yes=false -- purejsimage run --reader wdf --input raman.wdf \
  --plan job.json --output "Raman result" --embed-subset
```

Check the last product in `Raman result/summary.json`. All four ratios
are 3. At pixel (1, 0), the corrected peaks are 12 + 22 − 2 × 2 = 30
and 32 − 22 = 10. Divide 30 by 10. Try different windows in the
[Raman map](/scientific/raman/).

## Verify a result

Each command should return `verified` set to `true`. For a downloaded
ZIP, extract it first. Point `--bundle` at the directory containing
`complete.json`, without adding other files to it.

```sh
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" --mode integrity
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" --mode subset
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" \
  --mode original --reader wdf --input raman.wdf
```

| Mode | What a pass checks |
| --- | --- |
| `integrity` | The saved files, hashes, project, selection, arrays, masks, summary and preview agree. It does not rerun the measurement. |
| `subset` | The embedded samples reproduce the numbers and masks. Include `--embed-subset` at run time to enable this check. |
| `original` | The input and relevant companions match the saved identities. A new run reproduces the recorded results. |

An integrity check cannot authenticate the producer. Replay requires
compatible operation semantics and the recorded provider. An unknown
schema or unavailable replay returns an error. Keep the original bundle
intact. See [Verify a measurement bundle](/scientific/reproducibility/)
for an independent calculation.

## Repeat a region on three acquisitions

Download and unzip the [microscope examples](/measurements/v1/registered-example.zip) in the directory with the installed package. Use Node.js 26. Each folder has its own GSF, SPD, SPC, IPR and request. A uses landmarks. B has a different origin and its own matrix. They share the physical region and windows. C is unrelated.

```sh
node prepare.ts "three pairs"
pji=./node_modules/.bin/purejsimage
for id in A B C
do
  d="three pairs/$id"
  set -- --registered --reader edax --input "$d/map.spd" --image "$d/image.gsf" --spc "$d/map.spc" --ipr "$d/field.ipr"
  if "$pji" inspect "$@" > "$d/inspection.json" 2> "$d/diagnostics.jsonl" &&
     "$pji" plan "$@" --request "$d/request.json" > "$d/plan.json" 2>> "$d/diagnostics.jsonl" &&
     "$pji" run "$@" --plan "$d/plan.json" --output "$d/cli" --embed-subset > "$d/result.json" 2>> "$d/diagnostics.jsonl" &&
     "$pji" verify --bundle "$d/cli" --mode subset > "$d/verified.json" 2>> "$d/diagnostics.jsonl"
  then
    cat "$d/result.json"
  else
    cat "$d/diagnostics.jsonl" >&2
  fi
done
```

Expected results are 704 and 44 for A, 708 and 44 for B. C stops during planning with `UNSUPPORTED_OPERATION` and `MISSING_ALIGNMENT` on stderr. Its redirected plan is empty. A and B keep their results. Check the JSON files under each folder. Use a new directory for another run.

The TypeScript batch reads the shared `recipe.json` and writes separate `result` directories. It exits with code 1 after reporting C. Keep the two output streams separate.

```sh
node batch.ts "three pairs" > successes.jsonl 2> refusals.jsonl
```

For a single pair use the [registered spectrum walkthrough](/scientific/registered/). Supply `--registered` with `--reader edax` or `--reader bcf` for inspection, planning, running and original replay. Use `--image` for an external GSF, BMP, TIFF or SVS. Bruker files can supply an internal microscope plane. EDAX accepts `--spc` for energy and `--ipr` for pixel size. Use `--ipr-sha256` to check a known renamed companion. To inspect a sparse mineral analysis pair use [`inspect --reader mla-xpoints` with an optional JKF](/scientific/mla-xpoints/). A sparse table has no automatic map.

For [Tofwerk fibTOF](/scientific/tofwerk/) use `inspect --reader tofwerk --input fibtof.h5`. The output includes nominal mass centers, limits and spatial steps. Use the public reader for selections. The CLI only supports inspection for MLA and fibTOF.

## Commands and flags

Use `purejsimage COMMAND --help` for examples. A single-source ratio or NDVI job requires
`--reader wdf`, `--reader bcf`, `--reader envi` or `--reader sentinel2` and
`--input FILE`. The primary reader is always explicit.
Quote paths with spaces. Relative paths start in the current directory.

| Command | Arguments and output |
| --- | --- |
| `inspect` | Supply the source. Check datasets, axes, units, missing companions and raw reads. Add `--verbose` for up to 64 coordinates per lookup. |
| `plan` | Supply the source and `--request FILE`. Redirect stdout to a JSON file. Check selected indices, units, `costs` and `withSubset` before running. |
| `run` | Supply the source, `--plan FILE` and `--output NEW_DIRECTORY`. Create the parent directory first. The default omits native samples. Add `--embed-subset` only if you can share those samples. |
| `verify` | Supply `--bundle DIRECTORY` and `--mode integrity`, `subset` or `original`. Only `original` takes a source. |

## Request files

Use UTF-8 JSON with `schemaVersion` set to 1. A `registered-spectrum` request names `imageDataset`, `detectorDataset`, `alignment` with the current pair ID, `recipe` with a region and named windows and optional `patches`. See the [worked request](/scientific/registered/).

For peak ratios and NDVI the `roi` object contains
zero-based pixel indices `x`, `y` and positive integer `width`, `height`.
Choose the dataset, axis and unit reported by `inspect`.

- [Raman](/measurements/v1/raman.json), [EDS](/measurements/v1/eds.json) and
  [ENVI](/measurements/v1/envi.json) requests use `operation` set to
  `peak-ratio`, a `datasetId`, `spectralAxis` and `unit`. Each of
  `peakA`, `backgroundA`, `peakB` and `backgroundB` has inclusive
  `from` and `to` channel centers. If calibration is missing, use raw
  channel indices through the scientific reader. A stored
  [BCF spectrum](/scientific/eds/) cannot replace a missing spatial map.
  For [ENVI](/scientific/measurements/#envi), pass the `.hdr` beside one
  matching binary. Use `raster`, `channel` and `nm` for a calibrated
  uncompressed 16-bit Standard cube.
- [NDVI request](/measurements/v1/ndvi.json) uses `operation` set to
  `ndvi`, `datasetId` set to `B04` and a boolean `maskClouds`. Open
  `MTD_MSIL2A.xml` in a Sentinel-2 Level-2A SAFE product. Keep tile
  metadata, B04 and B08 in their original relative locations. Cloud
  screening also needs the SCL band. Check `missingCompanions` and
  restore missing files before planning.

## Set a read budget

Supply `--limits FILE` with positive integers. Unspecified fields take
their defaults. Run and original verification restore the saved limits.
To change them, make a new plan. This example deliberately refuses the
Raman request with `LIMIT_EXCEEDED` and exit status 1.

```sh
printf '%s\n' '{"maxExecutionBytes":1}' > tiny.json
npm exec --offline --yes=false -- purejsimage plan --reader wdf --input raman.wdf \
  --request raman.json --limits tiny.json 2> diagnostic.json
cat diagnostic.json
```

Use `2>` for the diagnostic. Redirecting stdout with `>` would leave an
empty file when planning fails. When scripting, check the command's exit
status before reading the plan.

| Limit | Default | Maximum |
| --- | ---: | ---: |
| `maxMetadataBytes` per open | 16 MiB | 128 MiB |
| `maxMetadataReads` per open | 8,192 | 65,536 |
| `maxIdentityBytes` per complete pass | 512 MiB | 4 GiB |
| `maxExecutionBytes` for numerical reads | 128 MiB | 1 GiB |
| `maxExecutionReads` | 65,536 | 1,048,576 |
| `maxWorkingBytes` for the numeric kernel | 16 MiB | 128 MiB |

Use byte counts in JSON. The fixed limits are 262,144 pixels, 4,096
selected channels and 16 MiB of embedded samples. A null `withSubset`
means embedding exceeds a budget.

The Raman run reads 844 bytes of metadata, hashes 920 bytes, rechecks
844 bytes of metadata, reads 64 bytes for the calculation and hashes
920 bytes again. That totals 3,592 logical bytes in 38 reads. Compare
`costs.logical.total` with `costs.logical.execution` and inspect
`costs.output.bundleBytes` separately. Kernel buffers exclude reader
allocations, result files and process overhead. Physical transfer and
process memory are unknown when their fields are null.

## Errors and cancellation

Success writes one JSON document with `schemaVersion` 1 to stdout and
exits 0. An input, budget, compatibility or I/O error writes a JSON
diagnostic to stderr and exits 1. Read `error.code` and `error.message`.
A completed comparison that differs also exits 1. Its stdout contains
`verified: false` and `firstDifference`.

Ctrl+C or SIGTERM asks the command to cancel. A handled cancellation
reports `ABORTED` and exits 130. A hard stop can leave an incomplete
directory. Inspect the original files and retry in a fresh destination.
