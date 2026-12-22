# Measure EDS counts on a microscope image

## Quick Answer

The bright square in this generated microscope image covers **four detector centers**. Together they record **704 counts at 1 keV** and **44 at 1.5 keV**. Drag a new rectangle, check the alignment or try a tiled image under **Patches**. Your files stay in this browser.

This practice pair has a known transform. For real measurements, [compare two regions of an alloy](/scientific/edax/#alloy) in detector coordinates or [inspect lunar soil](/scientific/eds/?sample=lunar) with its stored spectrum. Neither supplies an independently verified microscope-to-map transform. You can also [reconstruct a real annotated image](/scientific/patches/#image76) without an EDS file.

## Check the four pixels

The 10 × 8 image and 5 × 4 detector use continuous coordinates. Edges start at zero. A pixel at column 2, row 1 has its center at (2.5, 1.5). A calibrated axis gives the position of its first **center** at index zero.

For this control the detector faces the other way. Use `u = 5 − x/2` and `v = y/2` to map image edges into the detector. Test each detector center with the inverse `x = 10 − 2u`, `y = 2v`. The image rectangle includes the left and top edges and excludes the right and bottom. The detector column boundaries reverse after reflection.

The [GSF header](https://gwyddion.net/documentation/user-guide-en/gsf.html) stores meters. In A, the left and top edges start at 0.5 µm, and each step is 1 µm. The first image sample is at (1, 1) µm. The bright square spans image boundaries 2 to 6 on each axis, or 2.5 to 6.5 µm.

|Detector index|Position on the image in µm|1 keV|1.5 keV|
|---|---|---:|---:|
|(2, 1)|(5.5, 3.5)|121|8|
|(3, 1)|(3.5, 3.5)|131|9|
|(2, 2)|(5.5, 5.5)|221|13|
|(3, 2)|(3.5, 5.5)|231|14|

Try a narrower region. Enter image **X** and **Y** of 1.5, **Width** of 3.25 and **Height** of 4. This selects [2, 5.25) × [2, 6) µm. Only column 3 in rows 1 and 2 remains. You should see **362** and **23** counts. Choose **Reset** to restore the square.

## Repeat in the terminal

[Install PureJsImage 0.29.0](/cli/#install-from-npm) and download the [example and TypeScript files](/measurements/v1/registered-example.zip) to that directory. Run these commands there with Node.js 26 in a POSIX shell.

```sh
unzip registered-example.zip
pji=./node_modules/.bin/purejsimage
set -- --registered --reader edax --input A/map.spd --image A/image.gsf --spc A/map.spc --ipr A/field.ipr
"$pji" inspect "$@" > inspection.json
"$pji" plan "$@" --request A/request.json > plan.json
"$pji" run "$@" --plan plan.json --output registered-result --embed-subset
"$pji" verify --bundle registered-result --mode subset
"$pji" verify "$@" --bundle registered-result --mode original
node readback.ts registered-result
```

You can also unpack the [saved result](/measurements/v1/registered-result.zip) or open the ZIP directly in the [verifier](/scientific/reproducibility/).

## Inspect a registration

In **Alignment** use the four circles to fit image coordinates to detector coordinates. The square is a checkpoint. It tests a separate location. The image origin is at the upper left. The dashed line bounds the shared area. Move either cursor to see positions on both grids. A screen zoom changes only the display.

```text
Microscope x      0       2               6              10
                  |-------[===============)---------------|
Detector u        5       4               2               0
                          ↑               ↑
                       included        excluded
Detector row 0            .   .   .   .   .
Detector row 1            .   .   ●   ●   .
Detector row 2            .   .   ●   ●   .
Detector row 3            .   .   .   .   .
Detector column           0   1   2   3   4
```

- A similarity fit allows translation, rotation and a common scale. Use at least two distinct pairs. A full affine fit also permits shear and different X and Y scales. Use at least three noncollinear pairs. Choose reflection explicitly. A minimal fit can pass exactly through all its training points.
- Spread landmarks over the image. Disable a pair to exclude it. Reserve independently recognizable features as checkpoints. Inspect the root mean square (RMS) and largest residuals in detector pixels. Choose **Bad fit**. The checkpoint error rises from zero to 1.3125 pixels. The first window drops to 453. Choose **Restore**.
- Choose **Refit four times**. Each trial moves one detector landmark by the stated tolerance in one direction and refits. Compare the added and removed centers and both sums. The observed sensitivity range describes these four trials. It has no statistical confidence level.
- Try **B**. Its first X center is at 2 µm. The same physical selection starts at image x = 1 and gives 708 and 44 counts. The batch example supplies B's own matrix. **C** has the same dimensions but no alignment evidence. No region counts are available until you supply valid correspondences. A supplied matrix records a claim. Numerical replay cannot confirm physical alignment.

## Select native counts

Choose **Polygon**, then **Draw polygon**. Click each vertex on the microscope and choose **Finish**. You can edit individual coordinates or drag vertices. A center on a polygon segment counts. Rectangles use half-open edges. Neither operation interpolates counts. Only positions inside the image and detector overlap can contribute. The totals distinguish centers outside the ROI from selected centers outside the common footprint. See **Included indices and read budget** for the first 64 centers.

Use inclusive calibrated windows or zero-based bins. Overlapping windows may count a channel twice. The spectrum total always sums each participating channel once. A stored aggregate has no spatial positions. Try the partial map under **Acquisition** to see the difference.

## Use local files

For a real sample, [open the Allende meteorite scan locally](/scientific/edax/#repeat-on-the-allende-meteorite). The four originals total 1.23 GB. We could not confirm permission to redistribute a smaller pair. The supplied request uses four manual landmarks. Three held-out points have an RMS error of 4.71 detector pixels.

Select one complete [Bruker BCF](/scientific/eds/) with an internal image or select a separate GSF, BMP, TIFF or SVS image with the BCF or [EDAX files](/scientific/edax/). For BCF with multiple images choose one pair. Check the first centers and steps under **Source files and calibration**. Supply the alignment from known landmarks or an external reference with a direction and pair ID. A change of image, dataset or companion invalidates the previous pair ID.

A local preview starts with up to 256 × 256 image samples and 64 × 64 detector spectra. Numeric coordinates address the full planes. Choose **Center on region** to follow the selection. The worker sums the displayed detector spectra to show intensity. A saved run uses the requested native bins. Opening hashes every selected file and saving repeats that pass. Large originals can take longer to check than to measure.

## Run from TypeScript

Save this as `region.ts` beside the unzipped example. Run `node region.ts` on Node.js 26. The Node adapter opens explicit paths. Browser code can use `openRegisteredMeasurement` with `BlobSource` and the same request. Neither path registers a reader on the default image pipeline.

```ts
import { readFile } from 'node:fs/promises'
import { openRegisteredFiles } from 'purejsimage/analysis/measurements/node'
import { createRegisteredBundle } from 'purejsimage/analysis/measurements/registered'

const request: unknown = JSON.parse(await readFile('A/request.json', 'utf8'))
const session = await openRegisteredFiles('edax', 'A/map.spd', {
  image: 'A/image.gsf', spc: 'A/map.spc', ipr: 'A/field.ipr',
})
try {
  const plan = await session.plan(request)
  const result = await session.run(plan, { embedSubset: true })
  const { summary } = await createRegisteredBundle(result)
  console.log(JSON.stringify(summary.windows))
} finally {
  await session.close()
}
```

## Save and replay

**Request JSON** saves the input choices. **Plan JSON** adds the bound geometry, expected reads and limits. **Save job ZIP** runs the measurement and includes the project, result and verification files. **Load request or ZIP** checks the current pair before editing. Use the standalone verifier for jobs outside the editor's two-window and square-patch controls.

For GSF results saved before the pixel-center correction, integrity and embedded subset replay use the recorded coordinates. Original replay stops if the calibration differs. Check the physical selection against the field edges and save a new job with the corrected reader.

**Open in verifier** starts with integrity. Replay the optional numeric subset to check masks, sums and [stitched predictions](/scientific/patches/). Choose the original files to check their identities and read the source samples again. Embedded spectra and patches may reveal private data. Above 16 MiB of combined samples, the editor keeps the results and skips the subset and patch thumbnails. Keep the originals to replay those jobs. For a large slide use the streaming API.

To exchange the same files in another app, import `writeMeasurementZip` and `readMeasurementZip` from `purejsimage/analysis/measurements/registered`. Pass the file map from `createRegisteredBundle` to the writer. The reader accepts the lab's uncompressed ZIP layout, up to 64 MiB including headers and 4,096 files. Keep the ZIP bytes unchanged while using the returned views. Pass the map to `verifyRegisteredMeasurement` before relying on a result.

For a separate implementation, unpack the saved control ZIP into `registered-result`. From the [corpus checkout](https://github.com/PureJsImage/PureJsImage-corpus) with its oracle environment and generated controls ready, run the command below. It independently calculates the landmark fit, mask indices, individual samples, patch geometry, weights and summary. See [the CLI batch recipe](/cli/#repeat-a-region-on-three-acquisitions) for a changed origin and a refused input.

```sh
.cache/oracles/bin/python -B oracles/check_registered.py --bundle /path/to/registered-result --case A
```
