# Check a format before calling it stable

Run this from the root of an unreleased checkout with Node 26 and the project dev tools.
This small example should fail the real file count. It writes a report for each check.

```sh
node scripts/format-check.ts psd --files tests/fixtures/psd --jobs 3 --json psd.json
```

Use `psd`, `dng`, `openexr`, `htj2k` or `pdf`. Repeat `--files DIR` to add folders.
The command searches subfolders and counts identical bytes once. Use licensed originals.
It runs up to two Node workers and opens up to three tabs in one browser at a time.
Install the Playwright browsers. Chromium can also use Google Chrome on Linux.
Set `PY` to Python with Pillow, tifffile and imagecodecs. PSD needs ImageMagick. DNG needs NumPy and SciPy. PDF needs Poppler's pdfinfo, pdfimages and pdftoppm.

Save the final output of `node scripts/fuzz-formats.ts --cases 200000 --jobs 1` including
standard error. Pass the file with `--fuzz LOG`. The defaults are `artifacts/fuzz-formats.log`
and the shared run in `../work/next/fuzz/second.log`. A missing result fails the row.
Use a run from the code under review. The log does not identify the commit.

Exit 0 means all eight [checks](find-compare-read.md#when-a-format-is-stable) passed.
Read `rows` for the decision and `files` for the writer, hashes, distances and errors.
The command never changes the manifest. It cannot certify authorship or an outside review.

- PSD compares the merged image when present and the first pixel layer with ImageMagick.
  It requires exact samples after ICC conversion. Check opacity and layer order on differences.
- DNG requires exact sensor values from tifffile. For the raw picture, check the crop
  dimensions and 33 by 33 points including all four edges. NumPy and SciPy calculate
  the linear colors from the file tags and the sensor samples. Apply the same sRGB
  transfer curve and allow one level per channel for rounding. A correction the
  calculation cannot check fails the comparison. The writer is the software or,
  if unnamed, the camera maker.
- Compare default DNG brightness and framing with the embedded preview when present.
  Record the mean of each picture and look at them side by side with LibRaw. Use
  `magick -define dng:no-auto-bright=true -define dng:user-flip=0 file.dng reference.png`.
  LibRaw brightness alone misses the exposure and gain maps in some merged photos.
  A global tone curve cannot reproduce local edits or a monochrome camera effect.
- OpenEXR compares the bits of each full size channel with imagecodecs after promoting
  HALF to FLOAT. An unavailable reference fails the comparison.
- HTJ2K requires exact OpenJPEG values. Irreversible 8-bit transforms may round by one.
- PDF checks the page and figure inventory, first figure and first scanned page.
  Alpha must match. Fully hidden colors become white. Lossless figures must match exactly.
  JPEG and JPX allow three levels for rounding during reconstruction. Resampling
  a page may differ from pdftoppm by a mean absolute difference of five out of 255.

Five seeded regions per plane and level must equal crops. Each browser must match Node's
SHA-256 hashes or its specific refusal. DNG uses sensor planes for both checks.

Add a description in `scripts/format-check/formats.ts`. Include the reader, extensions,
writer field, independent comparisons, large header, fuzz family and exact test titles.
Review the guide and manifest against the titles before recording the `actual` digest
from the claims row. A text change makes this review due again. Record the review date
and plan link and set `clear` only when the outside reviewer has no open defect.
