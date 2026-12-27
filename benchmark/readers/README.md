# Compare with other readers

This tool opens many files with PureJsImage and with readers that share no code with it. It compares the stored values and
reports what is new since the last run.

```sh
npm run build
node benchmark/readers/compare.ts FOLDER... --state STATE.json --report REPORT.md --python PYTHON
```

Run it without arguments to see all options. It exits with 1 if there is a new difference without a known reason, or if a file
that opened before is now refused.

## What it compares

- Photos: every sample, the size, the bit depth, the channels, the orientation and the number of frames. Formats without loss must
  agree exactly.
- Measured data: the original samples with type, shape, order of the axes, scale, offset, unit, position and missing values.
  Large arrays are compared in several windows.

JPEG, AVIF, HEIC and lossy JPEG XL files may differ a little between correct decoders. `limits` in [`reasons.json`](reasons.json)
says how much. Each limit is the difference between two other decoders. PureJsImage has no part in it.

## Results

| Result | Meaning |
| --- | --- |
| equal | Both sides give the same values. |
| different, known reason | An entry in `reasons.json` explains the difference. |
| different | Nobody has explained the difference yet. |
| refused by us, by the other, by both | One side or both sides give an error. |
| no second reader | Only PureJsImage reads this file, or nobody does. |
| took too long | One side needed more time than `--seconds`. |

If the first reader and PureJsImage do not agree, the tool asks further readers and writes down what they say.

## Known reasons

Add an entry to `reasons.json` only when you know who is right. `files` is a regular expression for the path. `what`, `says` and
`max` limit the entry to one kind of difference. `right` names the side with the right values and `evidence` says how you know.
An entry can also describe a mistake of PureJsImage that is not fixed yet. Its `right` is then `the other`. An entry with
`"status": "refused by us"` says why PureJsImage does not open a file that another reader opens. The report lists the refused files
without such an entry.

## Other readers

Photos use Pillow, imagecodecs, FFmpeg and ImageMagick. Measured data uses the reader that people use in Python, such as tifffile,
h5py, Astropy, pydicom, nibabel or RosettaSciIO. The versions are pinned in
[`oracles/environment.txt`](https://github.com/PureJsImage/PureJsImage-corpus/blob/2c84f0abb6aec8e4efbd87254a44d16838f17695/oracles/environment.txt)
of PureJsImage-corpus:

```sh
python3.12 -m venv .tmp/readers-python
.tmp/readers-python/bin/python -m pip install --no-deps -r environment.txt
```

FFmpeg and ImageMagick are optional. The report and the state name all versions. A new version of a reader or of PureJsImage makes
the tool compare all files again.

## Safety

Some of these files are made to crash readers. Each side runs in its own process with a limit for time and memory. After a problem
the tool starts new processes. Python runs with `-I`. The tool never writes into the folders of the files.

You can stop a run with Ctrl+C or with `--for SECONDS`. The next run goes on from there.

## Files

- `compare.ts` runs both sides, keeps the state and writes the report.
- `ours.ts` opens a file with the built package and compares.
- `other.py` opens a file with the other readers.
- `reasons.json` holds the limits and the known reasons.

The [nightly workflow](../../.github/workflows/readers.yml) runs the tool on a part of the public files.
