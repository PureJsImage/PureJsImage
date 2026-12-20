# EDS maps and spectra from Bruker BCF files

## Quick Answer

Slide a window across the X-ray spectrum of [Apollo lunar soil 79221](/scientific/eds/?sample=lunar). The microscope image and spectrum came from the same Bruker BCF. The spectrum gives totals for the scan. For counts at a single pixel, try the [complete practice map](/scientific/eds/#workbench). Local files stay in your browser.

## Check the lunar spectrum

The window starts on channels 410 through 429. Open **See the counts in each channel** and add them. These 20 channels contain **13,040 of 126,948 counts**. Press the right arrow once on the slider. The new window drops 341 counts and adds 28, giving 12,727.

The [ASDF extract](/demo-data/scientific/lunar/apollo-79221.asdf) preserves the image, stored spectrum and energy calibration. Grayscale stretches the display only. For the original, download [FigS3_merrillite_context.bcf](https://zenodo.org/records/8403583/files/FigS3_merrillite_context.bcf?download=1) (4.76 MB) and choose **Inspect local BCF**. This view reads `image/0` and `SpectrumData0`. It accepts BCF files up to 20 MiB with a valid image up to 4,096 pixels per side and 1,048,576 pixels in total.

Katherine D. Burgess, Brittany A. Cymes and Rhonda M. Stroud, [Zenodo](https://doi.org/10.5281/zenodo.8403583), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [paper](https://doi.org/10.1038/s43247-023-01060-5) and [source, changes and checks](/demo-data/scientific/lunar/SOURCES.md).

With Node.js 26 and `purejsimage@0.28.0`, save this as `lunar.mts` beside the original. Run `node lunar.mts` to sum the same 20 stored channels.

```ts
import { readFile } from 'node:fs/promises'
import { MemorySource } from 'purejsimage'
import { bcfReader } from 'purejsimage/scientific/readers/bcf'

const source = new MemorySource(await readFile('FigS3_merrillite_context.bcf'))
const doc = await bcfReader.open({ primary: { id: 'lunar', source } })
const spectrum = await doc.openDataset('SpectrumData0')
if (!spectrum.readSeries) throw new Error('Missing spectrum')
let total = 0
for await (const block of spectrum.readSeries({
  axisId: 'energy', fixedIndices: [], start: 410, length: 20,
})) {
  const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
  for (let i = 0; i < block.length; i++) total += view.getUint32(i * 4)
}
console.log(total) // 13040
```

Run `npm exec --offline --yes=false -- purejsimage inspect --registered --reader bcf --input FigS3_merrillite_context.bcf`. Expect `storedSpectrum: true` and `MISSING_SPATIAL_COUNTS`. Every row lacks some positions. A missing spectrum gives no count for that pixel. The stored sum alone cannot establish an element or concentration.

## Recalculate the example

The [complete BCF example](/measurements/v1/bcf-map.bcf) starts at (0, 0) with corrected peaks of 6 and 10 counts. Their ratio is **0.6**.

To draw on a microscope image, [align the image and the EDS map](/scientific/registered/). Choose a complete BCF and supply paired landmarks. The image and spectrum can share a file without sharing a coordinate system.

Open **Channel values**. The pixel has counts 7, 1, 10 and 0 at 0.25, 0.375, 0.5 and 0.625 keV. The [EDS request](/measurements/v1/eds.json) uses the first and third channels as peaks. It uses the second and fourth channels for the two background means. Each peak spans one channel. Subtract to obtain 7 − 1 = 6 and 10 − 0 = 10.

A negative corrected peak is possible. A zero denominator produces an invalid mask entry. A window alone cannot identify an element. Check calibration, interferences, background choice and spectral resolution before interpreting a map.

## Try two refusals

1. Choose [Partial map](/measurements/v1/partial.bcf). The last row lacks a pixel. The reader exposes the recorded image and `SpectrumData0`, but the spatial job stops. A stored aggregate spectrum has no pixel locations. Get the complete acquisition before retrying.
2. Choose [Missing calibration](/measurements/v1/raw.bcf). The map contains count data without the energy offset and step. Inspect the raw channel indices. A keV measurement requires calibrated data.
3. Choose **Complete EDS map** to recover. This synthetic acquisition has 70,261 spatial events and 70,261 stored aggregate counts. Those totals can differ on other inputs. The measurement uses the map at `map/0`.

## Run from the terminal

Download the complete example and request above into a directory with the [PureJsImage CLI](/cli/#install-from-npm). Leave the names unchanged. Use a new output directory.

```sh
npm exec --offline --yes=false -- purejsimage inspect --reader bcf --input bcf-map.bcf
npm exec --offline --yes=false -- purejsimage plan --reader bcf --input bcf-map.bcf --request eds.json > job.json
npm exec --offline --yes=false -- purejsimage run --reader bcf --input bcf-map.bcf --plan job.json --output eds-result --embed-subset
npm exec --offline --yes=false -- purejsimage verify --bundle eds-result --mode subset
```

Check for six valid ratios between −0.075 and 0.6, then `verified: true`. The [verifier](/scientific/reproducibility/) accepts the resulting directory or a ZIP from this workbench. For your own BCF, copy it as `input.bcf` before using the command shown after **Run and verify**.

## Read and memory limits

`openMeasurementPreview({ kind: 'bcf', source })` opens and indexes the packed map once. The [BCF reader](/scientific-formats/#purejsimage-bcf) loads whole members. A small crop can therefore have zero additional numerical source reads after an expensive open. Keep the source unchanged during preview. Only a full [measurement](/scientific/measurements/) checks the source twice.

The browser allows 16 MiB of metadata reads per pass, 512 MiB for each identity pass, 262,144 output pixels, 4,096 selected channels and 16 MiB of optional samples. Try a smaller region for output limits. A smaller region cannot reduce the file's identity cost. Use [explicit CLI budgets](/cli/) to handle larger supported inputs. [Window arithmetic](/scientific/spectral-windows/) explains inclusive bounds and masks.
