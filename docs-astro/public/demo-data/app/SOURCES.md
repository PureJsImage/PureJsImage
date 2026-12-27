# Sources of the playground files

The two `nuclei` files, the satellite files and the screenshot are examples for `/playground/`.

## nuclei.tif and nuclei-labels.tif

- Source: image set BBBC039v1, https://bbbc.broadinstitute.org/BBBC039
- File: `IXMtest_C14_s8_w1612E3D43-FA7E-4FFB-BE53-F34A3A0CAFCD.tif` and the label image that belongs to it.
- Credit: We used image set BBBC039v1 Caicedo et al. 2018, available from the Broad Bioimage Benchmark
  Collection [Ljosa et al., Nature Methods, 2012].
- Licence: CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/
- Changes: written again as Deflate TIFF without the microscope metadata. Every pixel value is the same.
  The 72 pixels per inch of the original file is left out, because it is not the scale of the microscope.

## nuclei-outlined.webp

`nuclei.tif` with the outlines that the chain in `/blog/purejsimage-0-30/` found, saved as WebP. CC0 1.0, as above.

`/assets/pi-gallery.png` shows `nuclei.tif` as the Pi coding agent gets it from `@purejsimage/pi`. It is for the
gallery at https://pi.dev/packages. `node scripts/pi-gallery-picture.ts` records it from a real run of Pi, in which
a script takes the place of the model.

## satellite.tif

- Source: Landsat 7 Collection 2 Level-2, path 44, row 34, 29 June 2002,
  product `LE07_L2SP_044034_20020629_20200916_02_T1`, bands 3, 2 and 1.
- Credit: Landsat image courtesy of the U.S. Geological Survey.
- Licence: public domain,
  https://www.usgs.gov/faqs/are-landsat-data-cloud-still-considered-be-within-public-domain
- Changes: a square of 4,096 pixels, surface reflectance from 0 to 0.32 with gamma 0.6 as 8-bit color,
  written as a Cloud Optimized GeoTIFF with JPEG tiles of quality 75. It is a picture, not a measurement.

## vegetation

- `red.tif` and `nir.tif`: Landsat 9 Collection 2 Level-2, path 44, row 34, 25 June 2024,
  product `LC09_L2SP_044034_20240625_20240626_02_T1`, bands 4 and 5.
- `red2002.tif` and `nir2002.tif`: the Landsat 7 product above, bands 3 and 4.
- Credit: Landsat images courtesy of the U.S. Geological Survey.
- Licence: public domain, as above.
- Changes: the same 512 × 512 pixels of farmland in California. Values are surface reflectance times
  10,000, limited to 1 to 20,000 and stored as 16-bit integers. Clouds and shadows are not removed.

## screenshot.png

A picture of `/docs/api/resize/` on this site, made for this page.

## galaxy-thumb.webp

A small version of `/assets/readme/hubble-galaxy.jpg`: NASA, ESA, S. Beckwith (STScI) and the Hubble
Heritage Team (STScI/AURA), CC BY 4.0, https://creativecommons.org/licenses/by/4.0/

## harbor.png, before.png, after.png and after-small.jpg

Original artwork for What a model sees and What changed. The four files use the
MIT license of PureJsImage. Run `node scripts/harbor-samples.ts` to make them.
The JPEG shows the edits at 60% of the width and height, saved at quality 60.

## What changed

Run `node scripts/compare-samples.ts` to make the sheets and `galaxy-30.jpg` in `changes/`. Add
`--draw` to draw the settings page and the map again with Chrome.

- `settings-before.png`, `settings-after.png`, `map-2025.png` and `map-2026.jpg` are original
  artwork under the MIT license of PureJsImage. The page, the price and the island are invented.
- `galaxy-30.jpg` is [the galaxy photograph](/assets/readme/hubble-galaxy.jpg) credited above to
  NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), saved as JPEG at quality 30.
  `galaxy-sheet.webp` shows both.
- The command writes each sheet as PNG. The `*-sheet.webp` files are the same pictures as WebP at quality 90.

## Find copies

Run `node scripts/copies-samples.ts` to make the files in `copies/`.

- The original is [the galaxy photograph](/assets/readme/hubble-galaxy.jpg) credited above
  to NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  The JPEGs show a smaller copy, a crop and a quarter turn. The PDF embeds the smaller copy.
- The left and right views are overlapping crops of `satellite.tif` above.
  Landsat image courtesy of the U.S. Geological Survey, public domain.
- `sheet.webp` is what `npx purejsimage copies papers --of crop.jpg --sheet found.png` wrote for a folder
  with the galaxy, `paper.pdf`, `left.jpg` and `harbor.png`, saved as WebP.

## Draw and read a PDF page

Run `node scripts/pdf-sample.ts` to make `pdf/sample.pdf`, a small picture of each page and
`pdf/table.webp`. The script needs Chrome and the Lato fonts.

- The text, the table and the chart are original and use the MIT license of PureJsImage. The script
  measures the numbers with the encoder and the comparison of this library.
- Figure 1 is [the galaxy photograph](/assets/readme/hubble-galaxy.jpg) credited above to
  NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), at 520 pixels wide.
- The PDF contains the letters it uses from [Lato](https://www.latofonts.com/) by Łukasz Dziedzic,
  under the [SIL Open Font License 1.1](https://openfontlicense.org/).

## Check a citation

Run `node scripts/cite-sample.ts` to make the files in `cite/`. The script needs Chrome and the Lato fonts.

- The report about two desk fans is original and uses the MIT license of PureJsImage. All its numbers
  are invented. `fans-2.pdf` is a second revision with one corrected value.
- `fans-citation.json` is what `cite` wrote for the value 23.4 of `fans-1.pdf`.
- `place-1.png` is the picture that came with it. `place-2.png` is the same place in `fans-2.pdf`, as
  `openCitation` drew it.
- The PDFs contain the letters they use from [Lato](https://www.latofonts.com/) by Łukasz Dziedzic,
  under the [SIL Open Font License 1.1](https://openfontlicense.org/).

## lamps

Eight short reports about desk lamps, for `/guides/one-table-from-many-reports/` and `/guides/read-scanned-pdf/`.
`scripts/lamp-samples.ts --draw` makes them. All laboratories, lamps and numbers are invented. `result`, `full-load.png`
and `full-load.json` are the output of the commands on these pages, stored by the same script. MIT, as the library.
Font: Lato by Łukasz Dziedzic, SIL Open Font License 1.1.
