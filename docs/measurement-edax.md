# Read EDAX SPD counts and SPC spectra

## Quick Answer

An EDAX SPD map holds a spectrum at each detector pixel. Its matching SPC file can provide an energy scale and a separate stored spectrum. [Compare two regions of an alloy scan](/scientific/edax/#alloy) or open a local SPD and SPC together.

## Repeat the alloy measurement

Choose **4.35–4.65 keV**. The bright side changes. Each box contains 64 pixels. A starts at detector pixel (192, 92) and B at (232, 92). Coordinates and bins start at zero. The stop bin is excluded.

| Bins | A | B | Whole crop |
| --- | ---: | ---: | ---: |
| [207, 228) | 3,828 | 1,291 | 162,327 |
| [435, 465) | 149 | 828 | 27,051 |

Each value is a raw count sum. The display scales each window from zero to its own brightest pixel. The colors do not identify elements or measure concentrations.

The [373 kB NRRD crop](/demo-data/scientific/alloy/fig10-crop.nrrd) keeps all 1,100 bins in a 64 × 64 region of Jiří Kozlík’s [Figure 10 data](https://doi.org/10.5281/zenodo.13834660) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). See the [source, changes and checksums](/demo-data/scientific/alloy/).

To check the entire scan, download the [original SPD](https://zenodo.org/records/13834660/files/Fig10_EDS_AlTiNbMoCr_as-sintered.spd?download=1) and [matching SPC](https://zenodo.org/records/13834660/files/Fig10_EDS_AlTiNbMoCr_as-sintered.spc?download=1). Choose **Open SPD + SPC** and select both. Expand **Set a precise rectangle and check the totals**. All 1,100 sums over the 256 × 200 map agree with the stored spectrum for this pair, totaling 6,944,974 counts. The browser view accepts up to 512 × 512 pixels, 4,096 bins and 64 MiB of SPD counts.

In the same folder, use Node.js 26 to check the original files.

```sh
npm install purejsimage@0.29.0
stem=Fig10_EDS_AlTiNbMoCr_as-sintered
./node_modules/.bin/purejsimage inspect --registered --reader edax --input "$stem.spd" --spc "$stem.spc"
```

Expect `MISSING_IMAGE`. The SPC gives 0 keV at bin zero and 0.01 keV per bin. The deposit supplies no matching microscope image or IPR pixel spacing. Save this as `alloy.mts` and run `node alloy.mts`. Each line prints X, Y and the two window sums. Read down the rows for A, B and the whole crop.

```ts
import { readRegionSpectrum } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { createEdaxReader } from 'purejsimage/scientific/readers/edax'

const stem = 'Fig10_EDS_AlTiNbMoCr_as-sintered'
const reader = createEdaxReader({ spectrum: { name: stem + '.spc' } })
const doc = await reader.open(await createScientificPathContext(stem + '.spd'))
try {
  const map = await doc.openDataset('map')
  for (const [x, y, size] of [[192, 92, 8], [232, 92, 8], [184, 64, 64]] as const) {
    const { values } = await readRegionSpectrum(map, {
      displayAxes: ['x', 'y'], fixedIndices: [], spectralAxis: 'energy',
      x, y, width: size, height: size, reduction: 'sum',
    })
    const counts = (start: number, stop: number) =>
      values.subarray(start, stop).reduce((sum, n) => sum + n, 0)
    console.log(x, y, counts(207, 228), counts(435, 465))
  }
} finally {
  await doc.close?.()
}
```

## Choose the files explicitly

Download and unzip the [generated examples](/measurements/v1/registered-example.zip). In the [linked workbench](/scientific/registered/) choose **Open local files** and select `A/image.gsf`, `A/map.spd`, `A/map.spc` and `A/field.ipr` together. You should see `MISSING_ALIGNMENT`. Choose **Load request or ZIP** and open `A/request.json`. The four selected pixels contribute 748 counts.

[Install PureJsImage 0.29.0](/cli/#install-from-npm) in the directory containing folder A. Use the CLI to compare the axes and permitted operations.

```sh
pji=./node_modules/.bin/purejsimage
"$pji" inspect --registered --reader edax --input A/map.spd
"$pji" inspect --registered --reader edax --input A/map.spc
"$pji" inspect --registered --reader edax --input A/map.spd --spc A/map.spc --ipr A/field.ipr --image A/image.gsf
```

The optional `purejsimage/scientific/readers/edax` entry exports `edaxReader` and `createEdaxReader`. Name each companion explicitly and resolve its role from your selected resources. See `control.ts` for a runnable resolver. The reader never follows a path stored by the instrument. Only supply an SPC that belongs to this acquisition. A compatible number of channels cannot identify a spectrum. If an IPR was renamed, verify the association independently and supply the trusted SHA-256 using `--ipr-sha256`. A digest calculated from an unknown file cannot establish its provenance.

## Understand the arrays

- Supported SPD 1001 maps have a 1,068-byte header, one or two bytes per unsigned count and storage order Y, X, bin. The fast axis is `energy`. Request an XY plane at one bin or an energy series at fixed X and Y. Expect a dataset named `map`. The reader rejects mismatched lengths, unsupported widths and truncated maps.
- SPC 0.61 and 0.70 give a starting energy and eV per channel. Use `startEnergy + bin × evPerChan / 1000` in keV. The separate `spectrum` has no spatial coordinates. Its sum can differ from the SPD sum. An SPC shorter than the SPD channel axis cannot calibrate it.
- IPR 333 and 334 provide relative X and Y steps in µm. Without an IPR, use detector pixels. Without an SPC, use zero-based `bin` windows. If a selected sidecar fails validation, correct the selection or explicitly reopen without it. Replace the alignment after changing a file.

In the [RosettaSciIO EDAX examples](https://github.com/hyperspy/rosettasciio/tree/bc254db14cd7d4d23169b11aeb622a0a7eac1fbe/rsciio/tests/data/edax), the spectrum at (3,2) sums to 388 for `spd_map` and 2,069 for `spc0_61-ipr333_xrf`. The first has 2,500 bins at 0.005 keV. The second has 2,000 at 0.01 keV. The reader checks the stored samples, without background correction or peak attribution.

## Repeat on the Allende meteorite

The [University of Illinois SEM collection](https://publish.illinois.edu/allendedata/sem-data/) describes its [backscatter and X-ray scans](https://publish.illinois.edu/allendedata/how-to-use-this-website/). Download the four [69-G originals](https://uofi.box.com/s/o4l6syakonhcxmjbx8rmdg6i40mp4mlh) into `69-G`. Keep the BMP, SPD, SPC and IPR extensions. The examples contain the analysis choices only. Check the data owner's terms before sharing originals.

```sh
node allende.ts 69-G allende-result
./node_modules/.bin/purejsimage verify --mode subset --bundle allende-result
```

To try the same measurement in the [linked workbench](/scientific/registered/), expand **Source files and calibration**. Set the identity limit to **1.5 GB** and enter the known IPR SHA-256 `53b453651fc572843d8ef98d5323f6a0b79b1f52541fd2ee30744a45eee2e69a`. Open all four files. Load `allende-request.json` from the examples. Each full identity pass reads 1,229,642,604 bytes. The count operation itself needs 469,500 bins.

The BMP and detector are both 1024 × 800. A dark feature at image index (456,538) appears near detector index (452,577). Four manually chosen landmark pairs fit a similarity transform. Three other pairs have a root mean square error of 4.71 detector pixels. These are analyst choices without an instrument-certified alignment. The example polygon selects 313 centers and 94,393 counts. The 1.595 to 1.895 keV window has 24,298 counts. The 6.195 to 6.595 keV window has 1,368. Moving the first detector landmark by four pixels along each axis in separate refits gives ranges of 23,837 to 24,842 and 1,346 to 1,401. Use those ranges to judge sensitivity to that choice.
