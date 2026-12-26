# TESS observations of an asteroid, compared with Astropy

## Quick answer

PureJsImage and Astropy 8.0.3 read the same numbers from three NASA TESS files that follow the
asteroid (929) Algunde. The files have 18,373 rows. All nine tested fields are equal, which is
8,396,461 numbers including the missing ones. Sky coordinates become the same detector pixels
within 0.00000173 pixels. The first pixel of every 15 × 15 crop is the same.

This checks two steps: reading FITS binary tables, and turning sky coordinates into pixels. It does
not check the brightness of an asteroid.

## What the data is for

A telescope that watches a fixed field sees an asteroid move from pixel to pixel. MAST cuts a small
image around the asteroid from every TESS exposure and stores one image in each table row. To measure
how the brightness changes, a program needs the images, their errors, the quality flags, the
times, and the place of each crop on the detector. An independent asteroid photometry project used
PureJsImage for this and compared it with Astropy. The comparison here repeats that check.

| | Sector 72 | Sector 72 | Sector 92 |
| --- | ---: | ---: | ---: |
| Camera and CCD | 4, 2 | 4, 3 | 4, 4 |
| File size in bytes | 32,803,200 | 51,621,120 | 53,409,600 |
| Rows | 3,266 | 7,359 | 7,748 |
| Rows with a quality flag | 395 | 2,150 | 807 |
| Rows with some missing FLUX numbers | 91 | 91 | 33 |
| Rows with only missing FLUX numbers | 319 | 286 | 0 |
| Largest distance in pixels | 0.00000110 | 0.00000166 | 0.00000173 |

HDU 1 holds the table with 4,598 bytes in each row. HDU 2 holds the coordinates of the detector: a TAN
projection with SIP distortion of order 4.

## What is compared

1. TIME, TIMECORR, TGT_RA, TGT_DEC, QUALITY, TGT_X, TGT_Y, FLUX and FLUX_ERR, read in batches of 128
   rows with `openFits` and `openTable`. FLUX and FLUX_ERR hold 225 numbers in each row.
2. Both sides write every number as a little-endian float64 with one form of NaN. The SHA-256 of each
   field must be equal.
3. `createCelestialWcs` reads HDU 2. `skyToPixel` turns TGT_RA and TGT_DEC into pixels that count
   from 0. The distance to `astropy.wcs.WCS.world_to_pixel_values` must stay below 0.0001 pixels.
4. Subtract TGT_X and TGT_Y and round. The result is the first pixel of the crop on the detector. It
   must be equal in every row.

## The fast test

[Three small pieces](../../tests/fixtures/tess-asteroid/README.md) of these files are in the
repository. They hold 177 rows and take 216 kB with the expected values. The test needs no network and
no Python. It also changes one number, one NaN, one row and one WCS card, and checks that each
change is noticed.

```sh
npx vitest run --project fast tests/fits-tess-asteroid.test.ts
npx playwright test browser-tests/astronomy-tess-asteroid.pw.ts
```

## The whole comparison

This needs Node.js 24 or later and Python with Astropy. We used Python 3.12. The command downloads
138 MB from MAST. MAST makes the files for each request, so each of the two downloads takes a few
minutes. After that the comparison takes about one minute.

```sh
npm ci
npm run build
python3 -m venv /tmp/astropy
/tmp/astropy/bin/python -m pip install 'astropy==8.0.3' 'numpy==2.5.5'
node benchmark/astronomy/tess-asteroid.ts --python /tmp/astropy/bin/python --output result.json
```

The downloads stay in `benchmark/.tmp/tess-asteroid`, which git ignores. You can put
`tess72.zip` and `tess92.zip` there yourself, or name another folder with `--cache`. `--runs` sets how
often each file is read. The command ends with exit code 1 when PureJsImage and Astropy differ, or when
a file cannot be downloaded or opened. The message says which.

[tess-asteroid-source.json](tess-asteroid-source.json) records the file names, the row counts, the
hash of each field and the hash of the coordinates in HDU 2. Two downloads on the same day had
the same values in all of these. The ZIP files were different, because FITS checksum cards hold the
time of the download. A later download can also have a new date, or new asteroid positions. The command
then lists what changed, says that it is a change in the data, and compares PureJsImage with Astropy on
the new files.

### Make the small pieces again

```sh
/tmp/astropy/bin/python -I benchmark/astronomy/make-tess-asteroid.py make benchmark/.tmp/tess-asteroid
```

This writes the pieces, their expected values and `tess-asteroid-source.json`. The script uses Astropy
only. From a new download, the pieces differ in the date and checksum cards.

## Time and memory

[The recorded run](tess-asteroid.json) used Node.js 26.15.1 on an Intel Core i7-10700. The machine was
busy with other work. Five runs took between 0.73 and 1.19 seconds for the three files. Each
value is the median of five reads. Each read ran in its own process with the file already in the
disk cache. The time includes the hashes and the sky coordinates. MB counts the bytes of the nine
fields.

All three files in memory: 0.88 seconds, 20,950 rows and 39 MB per second.

| How the largest file (53 MB) is read | Seconds | MB per second | Peak process memory in MiB |
| --- | ---: | ---: | ---: |
| `readFile`, the whole file in memory | 0.35 | 41.5 | 173 |
| `openAsBlob`, parts of the file | 2.48 | 5.8 | 125 |
| `FileSource`, parts of the file | 5.15 | 2.8 | 149 |

The process used 79 MiB before it opened the file.

- Take `readFile` when the file fits in memory. It is the fastest.
- Take `openAsBlob` from `node:fs` when memory is short or the file is large. The file stays on
  the disk.
- `FileSource` gives the same numbers. It opens the file again for each read, so it is slower here.

Reading parts is slow because these nine fields are less than half of the row. The reader then
fetches each field of each row by itself, about 70,000 reads for this file.

As a side note, Astropy took 0.25 seconds for the same steps on the three files. It read each
file with `memmap=False` and worked on whole columns with NumPy.

## Limits

- The check covers reading these tables and one kind of projection, TAN with SIP. See the
  [other projections](../../docs/astronomy-wcs.md) for their own tests.
- It does not check the photometry of an asteroid, the background subtraction or the TESS
  calibration.
- It does not check that TGT_RA and TGT_DEC are the true position of the asteroid.
- It shows that both libraries find the same crop corner. It does not show that the corner is right.
  In one row the value is 485.49982, so a small change in the position would round to another pixel.
- The other seven columns, such as RAW_CNTS and FFI_FILE, are not compared.

## Source, credit and terms

The files come from the calibrated TESS full-frame images,
[doi:10.17909/0cp4-2j79](https://doi.org/10.17909/0cp4-2j79), sectors 72 (November and December 2023)
and 92 (May and June 2025). [TESScut](https://mast.stsci.edu/tesscut/) cut them with astrocut 1.5.1 on
December 26, 2026 from this address, once with `sector=72` and once with `sector=92`:

```text
https://mast.stsci.edu/tesscut/api/v0.1/moving_target/astrocut?x=15&y=15&units=px&sector=72&obj_id=Algunde&obj_type=smallbody
```

These data were collected with the TESS mission and obtained from the MAST data archive at the Space
Telescope Science Institute (STScI). The NASA Explorer Program funds the TESS mission for US
institutions. The Association of Universities for Research in Astronomy operates STScI under NASA contract
NAS 5-26555. This follows the [text that MAST asks for](https://archive.stsci.edu/publishing/mission-acknowledgements).

The [MAST data use policy](https://archive.stsci.edu/publishing/data-use) says that most data at MAST
are in the public domain and licensed under CC0. Its list of exceptions does not name the TESS
images. It asks researchers to acknowledge the mission and STScI. TESScut asks its users to cite
[Brasseur et al. 2019](https://ui.adsabs.harvard.edu/abs/2019ascl.soft05007B/abstract).
