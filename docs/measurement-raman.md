# Raman ratio maps from WDF files

## Quick Answer

Use `run --request` to find peak ratios across a map. Add `"reject":"spectrum"` and the detector limit to check every channel. Add `"order":"highest","take":3` to save the three highest ratios with their spectra. These options need version 0.32.0 or newer.

## Find places above a limit

Which places have a corrected ratio above 1.5? Count a place as unusable if any channel is missing, nonfinite or at least 65535. Show the spectra of the three highest usable ratios.

```sh
npx purejsimage run --reader wdf --input wood.wdf --output result --request '{
  "schemaVersion":1,"operation":"peak-ratio","datasetId":"image",
  "spectralAxis":"shift","unit":"cm⁻¹","roi":{"x":0,"y":0,"width":75,"height":56},
  "peakA":{"from":1084,"to":1102},"backgroundA":{"from":988,"to":1016},
  "peakB":{"from":1368,"to":1387},"backgroundB":{"from":1470,"to":1499},
  "above":1.5,"saturation":65535,"reject":"spectrum","order":"highest","take":3
}'
```

Use the [wood map](/measurements/v1/wood.wdf), a new output folder and version 0.32.0 or newer. Of 4,200 places, **1,105 match** and every place has a usable ratio.
The three highest are listed here. Coordinates start at zero.

| Column | Row | Ratio A/B | Full spectrum |
| ---: | ---: | ---: | --- |
| 74 | 46 | 2.664268 | `result/place-74-46.csv` |
| 71 | 47 | 2.658456 | `result/place-71-47.csv` |
| 71 | 48 | 2.607747 | `result/place-71-48.csv` |

- `matches.csv` lists `x,y,ratio` for every match. `places.csv` also includes stage positions when available, corrected peaks and every unusable place. Both tables go from left to right, one row at a time, even when the instrument scanned down columns.
- `rows` gives the selected matches in the requested order. Each has a plot, a JSON citation and a `spectrum` path. The file has columns `shift,counts` with all stored values in channel order. `spectra.csv` puts the selected spectra side by side and leaves gaps for missing or nonfinite values.
- `invalid` gives a reason and a citation for each selected unusable place. For a bad sample, `sample` and `places.csv` give the first offending channel (from zero), its position in the axis unit and its value. Nonfinite values appear as `NaN`, `Infinity` or `-Infinity`.

To check the first citation, run `npx purejsimage cite result/place-74-46.json wood.wdf`. Use a new output folder for each run.

### Choose the rules

- Set `saturation` to the first count that clips. Without it the check uses only storage limits. By default, `"reject":"windows"` excludes bad samples only in the two peak and two background windows. When other places have bad samples outside the windows, a caution gives their number. In a test map of 30,000 places these were 57, and two of them matched. Set `"reject":"spectrum"` to exclude them even when `"spectra":false`.
- Each window includes both endpoints. For each peak, subtract the mean background times the number of peak channels from the sum. Divide `netA` by `netB`. A negative corrected A or a nonpositive corrected B has no usable ratio. The indices in `channels` start at zero in file order.
- `above` and `below` exclude equality. Use both to select an open interval. Leave both out and set `order` to `highest`, `lowest` or `file` to include every usable ratio. Ties follow file order. Omitting `order` keeps the earlier row-by-row order.
- Totals and tables cover the rectangle. Details and citations cover up to 16 matches and 16 unusable places by default. Set `take` from 1 to 32. Use `nextOffset` as `offset` for the next page. Each run hashes the file and scans the region. Ranked pages past the first 32 may read the selected traces again.
- Set `"spectra":false` to skip plots and spectrum files, including on maps with more than 65,536 channels. If the default search cannot check outside the windows within its limits, a caution says so. A full-spectrum request that exceeds a limit fails.

In Node.js or a browser, pass the request as `measure` to `cite(file, { measure })` from `purejsimage/cite`. Read `places.rows`, `places.invalid`, `places.matchesCsv`, `places.table`, `places.spectraCsv`, `places.csv` and `places.pictures`. Citations follow the matches first, then the invalid places. Use `openCitation(citation, { file })` to recalculate one. In a [folder job](https://purejsimage.com/guides/one-table-from-many-reports.md), set `"each":"place"` beside `measure` and use unit `"1"`.

For another map, run `npx purejsimage inspect FILE`. Replace the windows, rectangle and limits. Give EDS energies in keV. For ENVI use the wavelength unit shown by `inspect`, either nm or µm. BCF positions are offsets from the first pixel. A mean peak ratio uses just the chosen windows. NDVI uses the chosen bands and optional cloud mask. Neither accepts `saturation`. Samples outside those inputs do not enter those calculations.

If the ENVI header marks a band as bad in `bbl`, a warning names its index when a window uses it. Choose a different window before relying on the result. The calculation keeps the band because dropping it would change the peak sum or the background mean. An invalid list gives a warning and has no effect.

For an interactive example, move across the [wood map](/measurements/v1/wood.wdf) and drag the four labels.

## Measure a peak by position

Run `npx purejsimage inspect wood.wdf` and find `peak-ratio` in `can`. The file supplies channel centers, but only you can choose which peaks matter. Replace both peaks and both backgrounds in the example command, check the rectangle in `roi` and remove `--example`. This command needs version 0.32.0 or newer.

For a peak near 1100 cm⁻¹, set `"peakA":{"nearest":1100}`. For a band, use `"peakA":{"from":1084,"to":1102}`. Each background needs `from` and `to`. Both ends count. The nearest channel must be unique and the requested position must lie within the measured range. This sample stops at about 1515 cm⁻¹, so a request for 1600 fails.

Both `run --request` and `plan` show the chosen centers as exact windows in `request`. In JavaScript, `session.plan(request)` accepts the same peak choices. The direct command reports the mean of the individual corrected ratios over the valid positions.

## Check a single pixel

The [wood map](/measurements/v1/wood.wdf) opens on corrected peak A. At (16, 21), the position is (9.6, 12.6) µm relative to the first binned point. The [preset request](/measurements/v1/wood.json) selects the following centers. Both endpoints count.

| Interval (cm⁻¹) | Channels | Result in counts |
| --- | ---: | ---: |
| Peak A, 1084 to 1102 | 4 | Sum 326.362152 |
| Background A, 988 to 1016 | 6 | Mean 30.784623 |
| Peak B, 1368 to 1387 | 4 | Sum 246.818798 |
| Background B, 1470 to 1499 | 6 | Mean 24.674054 |

Each corrected peak subtracts one background mean for every **peak** channel. With full precision, A is 203.223660 and B is 148.122583, rounded here to six decimals. Select **Ratio A / B** to see their quotient. Neither the map colors nor these example windows identify a compound. Inspect the spectrum and choose bounds for your own analysis.

Click to pin a point. **Compare** keeps that spectrum while you move to another location. Drag across the map to select a rectangle. The **Region** fields use zero-based X and Y and a width and height in pixels. Use the arrow keys on the map or window labels to make small changes. The background edges are dashed. The chart runs from low shift to high shift, even when the file stores descending, unevenly spaced centers.

## Try a four-channel control

Choose **Four-channel control** or download [raman.wdf](/measurements/v1/raman.wdf) and [raman.json](/measurements/v1/raman.json). The [CLI walkthrough](/cli/#run-the-raman-example) runs the same measurement. The first selected pixel (1, 0) contains 2, 12, 22 and 32 counts at 500, 525, 575 and 610 cm⁻¹. Check **Channel values**.

- A includes 525 and 575. Subtract the background at 500 twice to get 12 + 22 − 2 × 2 = 30.
- B includes 610. Subtract the background at 575 once to get 32 − 22 = 10.
- The ratio is 3 at all four pixels. The 575 channel contributes to two windows.

## Save a measurement

**Run and verify** reopens the file and checks its entire content before and after execution. The worker checks the saved files and, if selected, repeats the calculation on embedded samples. **Open in verifier** lets you run [each check separately](/scientific/reproducibility/), including comparison with the original.

Download the plan and use the command beside it with the [PureJsImage CLI](/cli/#install-from-npm). For a local input, put a copy named `input.wdf` beside `job.json`. Keep the file unchanged. The ZIP includes NumPy arrays in product, Y, X order. A zero in the matching mask means invalid, even if a value looks plausible. A PNG keeps only the rendering.

## Compare a ceria map

Download the [original ceria WDF (12 MB)](https://zenodo.org/records/21018471/files/CPGO3-mapping-50x50micron-100x-5p-60s.wdf?download=1) and choose **Open local WDF**. Each of the 51 × 51 pixels has 1,015 channels in descending order. Select **Ratio A / B** and enter these inclusive windows in cm⁻¹.

| Peak | Peak window | Background window |
| --- | --- | --- |
| A | 450 to 475 | 390 to 405 |
| B | 550 to 595 | 675 to 690 |

Pin **(24, 10)** to see the highest ratio, **1.708858**. Swap X and Y to get **0.1604363** at (10, 24). The first point is at (−271, −15) µm on the stage. Both companion text maps, `Map3-Ratio` and `Map11-IF2gtoD550`, peak there too. Their values differ from this illustrative window ratio.

To repeat the calculation in a POSIX shell, [install PureJsImage](/cli/#install-from-npm) and put the WDF in the same directory. Use a new output directory for each run.

```sh
file=CPGO3-mapping-50x50micron-100x-5p-60s.wdf
cli=./node_modules/.bin/purejsimage
cat > ceria.json <<'JSON'
{
  "schemaVersion": 1, "operation": "peak-ratio", "datasetId": "image",
  "roi": {"x": 0, "y": 0, "width": 51, "height": 51},
  "spectralAxis": "shift", "unit": "cm⁻¹",
  "peakA": {"from": 450, "to": 475},
  "backgroundA": {"from": 390, "to": 405},
  "peakB": {"from": 550, "to": 595},
  "backgroundB": {"from": 675, "to": 690}
}
JSON
"$cli" plan --reader wdf --input "$file" \
  --request ceria.json > ceria-plan.json
"$cli" run --reader wdf --input "$file" \
  --plan ceria-plan.json --output ceria-result --embed-subset
"$cli" verify --bundle ceria-result --mode original \
  --reader wdf --input "$file"
"$cli" verify --bundle ceria-result --mode subset
```

Check for 2,601 valid ratios and 655,452 embedded sample bytes in `ceria-result/summary.json`. Both checks should return `"verified":true`.

Zonghao Shen, Miguel Angel Morales-Zapata, Alodia Orera, Miguel Laguna-Bercero, Carmen Jiménez and Mónica Burriel published the [ceria dataset](https://doi.org/10.5281/zenodo.21018471) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) with their [Raman spectroscopy paper](https://doi.org/10.1039/D6TA05437D). The original WDF includes vendor scripts and local paths. This example reads the measurements locally and runs no embedded scripts.

The original is 11,983,003 bytes. Its SHA-256 is `82bc5d28474876f8023202769f01421574aa047aa4df9539dee944ce504119be`.

## Supported inputs and limits

The [WDF reader](/scientific-formats/#purejsimage-wdf) needs a rectangular Raman map for these spatial jobs. If a scan stopped early, the reader uses complete rows for an X-fast scan or complete columns for a Y-fast scan. A warning gives the number of missing spectra and any measured points left outside this rectangle. The stored stage origins must agree with the grid. A trace alone has no spatial map. A unitless axis offers raw channel indices only. A missing label never implies cm⁻¹.

`openMeasurementPreview({ kind: 'wdf', source })` keeps one stable source open. Its point spectra and `preview(request)` results lack a content check. Reopen after replacing a file. For saved evidence use [openMeasurement and its plan](/scientific/measurements/). An empty interval is refused. A nonfinite input invalidates affected products. A corrected peak counts as zero if its magnitude falls within the rounding error of the sums. A zero denominator makes the ratio invalid. Magenta marks invalid pixels.

Limit a region to 262,144 pixels (4,096 per side for display) and the union to 4,096 channels. For a larger selection, measure smaller rectangles. The browser allows 16 MiB of embedded samples, 128 MiB of logical numerical reads and 512 MiB per full identity pass. The reader checks stage coordinates at open, so an unusually large grid may exceed the metadata budget before cropping. [CLI limits](/cli/) and [spectral windows](/scientific/spectral-windows/) explain other options.

## Sample credit

Md. Tipu Sultan, Mikko Juhani Valkonen, Muhammad Awais, Paula Nousiainen, Kristiina Lillqvist, Shennan Wang and Lauri Rautkari published [Acetylation of Never-Dried Wood via Diffusion-Driven Solvent Exchange](https://doi.org/10.5281/zenodo.20675391) on Zenodo in 2026 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The example adapts `Delignified_SE-acetylated_map.wdf`. It crops zero-based rows 19 through 130 and all 150 columns. Each float32 value averages 2 × 2 positions and three adjacent channels, starting at channel 521. Each new center uses the middle channel's shift. The 75 × 56 grid starts at (0, 0), with a 0.6 µm step. It omits the original instrument metadata. Use the full acquisition for research.

Rebuild with `node scripts/wood-raman-sample.ts /path/to/Delignified_SE-acetylated_map.wdf` in a development checkout. The [file manifest](/measurements/v1/manifest.json) lists byte lengths, hashes and licenses.
