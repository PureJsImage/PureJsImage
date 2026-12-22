# Read MLA xpoints spectra and JKF links

## Quick Answer

Use `purejsimage/scientific/readers/mla-xpoints` to read individual observations from FEI or Thermo MLA xpoints 3.2 files. A matching JKF version 4 file adds frame, particle and grain IDs. Keep the record number with the position. Several measurements can have the same X and Y.

## Check two observations at the same location

Unpack the [generated control and TypeScript example](/measurements/v1/registered-example.zip) in the directory with the [PureJsImage 0.29.0 installation](/cli/#install-from-npm). Run these commands with Node.js 26.

```sh
./node_modules/.bin/purejsimage inspect --reader mla-xpoints --input points.xpoints --jkf points.jkf
node points.ts points.xpoints points.jkf 0
node points.ts points.xpoints points.jkf 1
```

Both records have position (3,2) and IDs 71, 9 and 27. The first contains 9, 17 and 224 counts. It starts at byte 0 and occupies 83 bytes. The second starts at byte 83 and occupies 84 bytes. It has two bins with 256 and 65,535 counts. Its last array element is 65,536, the missing value for variable lengths. Skip it. The correct total is 65,791.

## Select a record

`mlaXpointsReader` opens the primary file alone. For joins use `createMlaXpointsReader({ jkf: { name } })` and resolve only the selected companion. `points.ts` shows the full resolver and a bounded series read. JKF positions, record offsets, lengths and backscatter fields must agree. A missing or mismatched selected file stops the join. Omit `--jkf` to inspect the unlinked observations without inventing grain IDs.

|Dataset|Series axis and fixed index|Meaning|
|---|---|---|
|`points`|`field` at `record`|X, Y, width, height, backscatter mode and fraction, bin count, byte offset and byte length. A verified JKF join adds frame, particle and grain.|
|`spectra`|`energy` at `record`|Unsigned counts by bin. Check the descriptor for the sample type and missing value.|

Keep X and Y in their recorded coordinate system. The supported files do not establish calibrated energy or a physical relationship to an image. Do not fill the gaps between records or assign a grain by a nearest position. A spatial [EDS measurement](/scientific/registered/) needs a count grid and independent alignment evidence.

## Plan the index and check the source

Opening scans and hashes the primary once. Subsequent reads use a bounded offset index. Close the document before replacing a file. Supply the expected SHA-256 for the primary and companion when reopening known sources. If a checksum changes, reacquire the original pair. This reader accepts primary files below 4 GiB, at most 1,048,576 records, JKF files up to 64 MiB and at most 16 MiB for each decoded particle. Set `maxRecords` to lower the index limit.

For [Kindisch, sample 3 X-Ray](https://doi.org/10.14278/rodare.4896), all 2,981 observations joined. Record 2111 has position (295,345), frame 151, particle 8, grain 3 and 3,352 counts across 2,000 bins. This acquisition contains one-byte samples. The small generated example exercises mixed widths and lengths. The data repository lists the authors and CC BY 4.0 terms. Keep the original pair separate from the generated files.

```sh
node points.ts 3_test_X-Ray.xpoints 3_test_X-Ray.jkf 2111
```
