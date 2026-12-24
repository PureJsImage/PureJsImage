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

- PSD checks the merged picture when present and the first pixel layer. Alpha must match.
  See [PSD differences](#psd-differences) for color conversions and layer opacity.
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
- OpenEXR compares channel bits with imagecodecs or OpenEXRCore. HALF becomes FLOAT.
  UINT stays unsigned. An unavailable reference fails the comparison.
- HTJ2K compares samples with OpenJPEG. Reversible samples must match exactly.
  Irreversible transforms may round by one at the sample depth.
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

## File sets

The December 23 runs used the following inputs. Set `B` to the folder holding
`nx-corpus` and `incoming`. Use a scratch folder for `TMPDIR` and the reports.

```sh
extra=tests/fixtures/format-check
node scripts/format-check.ts psd --files "$B/nx-corpus/.cache/materialized/document/psd" --files "$extra" --jobs 2 --json "$TMPDIR/psd.json"
node scripts/format-check.ts openexr --files "$B/incoming/exr" --files "$extra" --jobs 2 --json "$TMPDIR/exr.json"
node scripts/format-check.ts htj2k --files "$B/incoming/htj2k" --files "$extra" --jobs 1 --json "$TMPDIR/ht.json"
```

The [nine extra files](../../tests/fixtures/format-check/README.md) include the writer
and license details. We count the application that wrote the file. Several applications
use the OpenEXR library. The Python HTJ2K writer sets the headers and writes six tiles in
reverse order. It uses OpenJPH packets. OpenJPEG recovered all 6,144 source samples.

The [reference list](../../scripts/format-check/references.ts) uses SHA-256 of the input
to identify exports without a writer name. In zenodo-scenarios-cmyk the version resource
says Photoshop. XMP CreatorTool and the last softwareAgent both say Illustrator CC 22.
The check counts Illustrator. The FFmpeg export has a lavc tag.

Imagecodecs cannot read the sampled channels of flowers.exr (B44) and xyz_yc.exr (PIZ).
OpenEXRCore 3.1 decoded each scan line chunk with `exr_decoding_run`. We kept BY and RY
on their own grid with one sample per two columns and two rows. Y has every sample.
The reference list holds SHA-256 of each plane as big-endian FLOAT values in row order.

For openjph-dec_rev53_64x64_yuv.jph, OpenJPEG 2.5.4 supplied component values before
color conversion. Each chroma value fills its 2 by 2 cell. The check compares the hash of
interleaved Y, Cb and Cr, then checks RGB output against imagecodecs. For the 16-bit
irreversible file, adjacent values can differ by 255 in the low byte. Comparing whole
samples gives a maximum of one and a mean absolute difference of 0.086 out of 65,535.

## PSD differences

The first run compared 22 merged pictures and 19 first pixel layers to ImageMagick 7.1.2-18.
The numbers below are absolute differences in output sample units. For GIMP 3.2.8 we
used the merged import for the composite and the GEGL buffer of the layer for its pixels.
The [checker](../../scripts/format-check/psd.ts) stores the small GIMP and LittleCMS
references by input SHA-256. Other inputs still need a live comparison.

**Eleven exact.** These were the merged bitmap, both pictures in 4x4-8bit-duotone,
adjustment-nested-composition-1, transparentbg-gimp and zenodo-grape-seeds-mazuela,
and the layers in gradient-styles and zenodo-raposas-illustration. Both GIMP and
ImageMagick read the first four gray samples of the duotone as 24, 50, 94, 172 in the
merged picture and 24, 50, 94, 173 in the layer. Those are different stored samples.
The reader returns gray values. It does not simulate the inks.

**Eighteen within one.** Seventeen round differently after profile conversion.

- Merged pictures in 4x4-16bit-grayscale and 4x4-8bit-index-color.
- Layers in adjustment-fillers, blend-and-clipping, psdjs-example-cmyk,
  zenodo-core-scan-gray16 and zenodo-scenarios-cmyk.
- Both in clipping-mask, group, hidden-groups, mask-density-layervectormask and
  zenodo-venn-diagram.

The last one was the merged gradient-styles. With ImageMagick's `psd:alpha-unblend=off`
we can remove white once and round at the end. For positive alpha, clamp
`round(255 - 255 * (255 - sample) / alpha)` to the byte range. At alpha 221 the stored
239 gives 237. ImageMagick gave 236. All 532 affected pixels now agree.

**Twelve larger differences.** The first column names the picture or layer.
The second gives the original maximum.

| Picture | Max | What the comparison found |
| --- | ---: | --- |
| layer-name-emoji layer | 127 | All 16 black pixels have alpha 255 in GIMP. The opacity byte is 128. ImageMagick applied it. The separate layer now matches GIMP exactly. |
| 4x4-16bit-lab merged | 16,339 | Different Lab scales. With the stored axes and LittleCMS the maximum is 35 and the mean is 4.85 out of 65,535. |
| 32bit5x5 layer | 64,379 | ImageMagick returned black for the ZIP layer with prediction. GIMP read the uniform background. The maximum is 12 and the mean is 5 out of 65,535. |
| 32bit5x5 and 4x4-32bit-rgb merged | 20 and 19 | Rounding after the linear to sRGB conversion. GIMP also gave first RGB bytes (236, 242, 251) and (10, 0, 178). |
| psdjs-example-cmyk and zenodo-scenarios-cmyk merged | 253 and 204 | ImageMagick left white in the ink samples. Removing it before the ICC conversion gives maxima of 2 and 5 and means of 0.0019 and 0.0304 out of 255. |
| 4x4-16bit-cmyk merged | 31 | ICC table interpolation. Mean 4.10 out of 65,535. |
| psdjs-example16 merged and layer | 9 and 8 | Profile conversion. Means 3.64 and 2.75 out of 65,535. |
| zenodo-core-scan-gray16 merged | 7 | Gray profile conversion. Mean 0.33 out of 65,535. |
| zenodo-raposas-illustration merged | 2 | Three red samples at the bottom of the profile curve became 2 where ImageMagick gave 0. All others were within one. |

The [single layer example](../inspect.md) keeps opacity and fill separate. The test
with opacity 128 and fill 51 checks that only the enabled mask scales the stored alpha.
The merged picture already includes the effects of blending.

For Lab, the first stored values are 12,498, 46,153 and 10,988. Lightness is
`100 * L / 65535`. Each signed axis is `sample / 256 - 128`. This gives
(19.0707, 52.28515625, -85.078125). ImageMagick reported (19.0707, 52.0837, -84.7451).
GIMP gave RGB bytes (1, 2, 178). Using D50 Lab doubles and relative colorimetric
conversion to sRGB16 without optimization, LittleCMS gave (2462, 2, 45748).
The reader's matrix gave (2427, 9, 45748).

For the 32-bit background, GIMP read linear samples (0.83526611328125, 0.88623046875,
0.96075439453125). Its sRGB16 values were (60539, 62142, 64391). The reader gave
(60542, 62142, 64379). The first samples in 4x4-32bit-rgb were about
(0.00291777, 0.00000334, 0.44525754) before conversion.

For CMYK with partial alpha, clamp `round(255 * ink / alpha)` before applying the
embedded profile. For example (1, 5, 30, 0) at alpha 31 becomes (8, 41, 247, 0).
The reader interpolates across 16 corners in a four dimensional table. LittleCMS
can round differently. We check alpha separately and require every bit to match.

The color limits below use these measurements. They bound both the largest error and
the mean over all samples. They apply to this comparison, with no promise for other profiles.

| Conversion | Maximum | Mean |
| --- | ---: | ---: |
| No color conversion | 0 | 0 |
| ICC to 8 bits | 2 | 0.5 |
| ICC to 16 bits | 32 | 8 |
| Merged CMYK with alpha to 8 bits | 5 | 0.1 |
| 16-bit Lab sample above | 36 | 10 |
