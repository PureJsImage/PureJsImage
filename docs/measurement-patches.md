# Predict on patches and stitch the result

## Quick Answer

Can you put a nucleus back together from four patches? Find the yellow outline in [Image 76](/scientific/patches/#image76). Select **Stitched**, then **Difference** to check every signal value and label.

## Check a nucleus at a crossing

At (208, 208), the fluorescence signal is 470 and the manual label is 14. Four patches contribute 101, 89, 123 and 212 pixels. That gives the same 525 pixels as the original mask. Use **Next crossing** to check another nucleus. **Whole frame** shows how little of the field has labels.

Each input is 256 × 256. Discarding a 16-pixel border on each side leaves a 224 × 224 interior. The interiors overlap by 32 pixels. Each patch owns a smaller region, its core. Only the owner writes each output pixel. The browser stitches each plane separately, then compares it with a direct read of the full TIFF. A pixel counts as uncovered if either plane lacks an owner, or changed if both are covered and either value differs.

Expect 209 distinct nonzero IDs, 96,218 labeled pixels, zero changed and zero uncovered. The check includes the last row and column. A black difference image means the identity operation preserved the samples. The authors drew the outlines by hand. No model predicts them here. The display maps fluorescence from 150 to 1,000 for every patch. The calculation keeps the full uint16 values and uint8 palette indices.

Johanna Jukkala and Guillaume Jacquemet, [ZeroCostDL4Mic StarDist 2D light dataset](https://doi.org/10.5281/zenodo.7949940), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [demo ZIP](/demo-data/scientific/patches/image76.zip) contains the two renamed, unchanged TIFFs and the [source and checksums](/demo-data/scientific/patches/SOURCES.md). ZIP SHA-256 `dfcb416f46d6181836c934788cd3e088bddd131e363e326d83367d8bca1ee61b`.

## Reproduce the mask check

Unpack the demo ZIP. With Node.js 26 and `npm install purejsimage@0.28.0`, save this as `check.mts` beside `labels.tif` and run `node check.mts`. This example uses the mask's single uncompressed strip at byte 1696 as an independent reference. Use that offset only with this exact file.

```ts
import { readFile } from 'node:fs/promises'
import { MemorySource } from 'purejsimage'
import { tiffReader } from 'purejsimage/scientific/readers/tiff'
import { collectPredictions, planPatches, readPatches } from 'purejsimage/analysis/measurements/registered'

const bytes = await readFile('labels.tif')
const doc = await tiffReader.open({ primary: { id: 'mask', source: new MemorySource(bytes) } })
const mask = await doc.openDataset('series-0')
const plan = await planPatches(mask, {
  binding: { sourceId: 'mask', datasetId: 'series-0', displayAxes: ['x', 'y'], fixedIndices: [] },
  size: [256, 256], halo: 16, overlap: [32, 32],
  spacing: { x: 1, y: 1, unit: 'pixel' }, channels: [0],
  layout: 'HWC', dtype: 'native', kind: 'labels', sampling: 'nearest', padding: { mode: 'edge' },
})
const { data, uncovered } = await collectPredictions(plan, readPatches(mask, plan), {
  kind: 'labels', policy: 'core',
})
const id = data[208 * plan.width + 208]
let pixels = 0, changed = 0
for (let i = 0; i < data.length; i++) {
  if (data[i] === id) pixels++
  if (data[i] !== bytes[1696 + i]) changed++
}
console.log({ id, pixels, changed, uncovered }) // 14, 525, 0, 0
await doc.close?.()
```

## Follow a seam

For a small prediction you can check by hand, open the [tiled microscope practice example](/scientific/registered/#patches). The red channel has a bright 20 × 20 square. Use **Threshold** at 128 and **Stitched**, then **Select particle**. The predicted rectangle covers four native detector centers. Switch to **Identity** and **Error** to check all 2,000 image pixels against direct processing.

The [generated TIFF](/measurements/v1/registered-tiles.tif) stores RGB samples on a 50 × 40 grid in twelve 16 × 16 tiles. A storage tile and a model input have different jobs. This prediction requests 16 × 16 inputs with a two-pixel border called a halo on each side. The usable width is 12. Four pixels of overlap leave an eight-pixel stride. The last inputs extend past the image. Padding gives the predictor values there, with zero validity.

```text
Base x       0         10      18      26               50
             |----------|-------|-------|------ ... ------|
First input   [--------- usable ---]     starts at −2, ends at 14
Second input         [---------- usable ----]  from 6 to 22
First owner  [0,10)     [10,18) [18,26)   ...
```

Input 1 starts at (−2, −2) and has 196 valid locations. The first two usable intervals are [0,12) and [8,20). The split at 10 gives x = 10 to the second core. On this grid the point (20,20) appears in four inputs and belongs to patch 15 in the one-based display. The API uses index 14. Use `mapPoint(patch.fromBase, point)` to locate an image point and `ownedPatchPoint` to keep a single valid detection. Apply `patch.toBase` to coordinates measured from the input's top left, including the halo.

## Run the two examples

Unpack the [TypeScript examples](/measurements/v1/registered-example.zip) next to the [PureJsImage 0.28.0 installation](/cli/#install-from-npm). Run with Node.js 26.

```sh
node control.ts
node stream.ts
```

`control.ts` compares all 80 pixels in the smaller GSF image, counts a seam point once and measures the predicted region. `stream.ts` requests 1 µm steps as `1e-6` m on each axis and sends completed regions to a sink. It reports 80 covered, zero uncovered and 16 positive pixels. To connect a different predictor, replace `classify` with an async function returning one integer label per input position. Preserve the patch ID, index and validity. This is the contract for a single intensity channel.

```ts
import type {
  ImagePatch,
  PatchPrediction,
} from 'purejsimage/analysis/measurements/registered'

export async function predict(
  patch: ImagePatch,
  classify: (input: ImagePatch) => Promise<Uint8Array>,
): Promise<PatchPrediction> {
  const data = await classify(patch)
  return { id: patch.id, index: patch.index, data, valid: patch.valid }
}
```

## Choose sampling and ownership

1. Call `planPatches` on the original numeric dataset. Bind a source identity, dataset, ordered axes and fixed indices. Provide `size`, `halo` and either `stride` or `overlap`. Spacing uses `pixel` or the exact calibrated unit on both axes. The planner selects the coarsest suitable level without exceeding the requested step on either axis. Check `gridToBase` and `toLevel` for fractional or anisotropic scales.
2. Choose channels in output order. HWC stores components together at each location. CHW stores a plane at a time. Native nearest sampling preserves labels. For fractional intensity sampling choose float32 and bilinear interpolation. Optional scaling uses a fixed gain and bias per channel. The displayed colors never enter the calculation.
3. Iterate `readPatches` in order. For integer labels use `kind: 'labels'` and `policy: 'core'`. For scores, `mean` averages valid overlapping values outside the halos. Zero weight means no contributor. Do not interpret it as background. Output stride is one. Duplicate, missing, foreign and incorrectly shaped predictions fail.
4. Feed `stitchPredictions` a sink that finishes writing before it resolves. Core mode emits owned rectangles. Mean mode holds a ring of rows and emits completed rows. The bounded `collectPredictions` helper keeps a full output for small comparisons. Map the output through `gridToBase` before passing a rectangle back to the [spectrometer](/scientific/registered/). A bounding rectangle includes gaps between separate objects.

The planner uses the native offset and scale of an overview when its axes align with the base axes and it covers the requested centers. A shifted overview may suit a crop and miss part of the complete image. The planner skips incompatible levels.

A sample is valid only if the selected channels have usable values. This includes per-channel missing markers. With edge padding, an incomplete last cell whose center lies beyond the selection repeats the nearest in-bounds sample and stays invalid. Reduce the spacing if the selection contains no centers.

## Check memory and the saved arrays

Set `maxWorkingBytes` for the input plan and stitcher separately. Account for both at once, plus decoder work, model buffers and any tiles retained by your sink. `maxPatches` limits enumeration. Keep concurrency at one unless the added live inputs fit. The optional decoded tile cache uses a separate byte limit counted in the plan. A bounded `maxReorder` allows early results. Wait for completion before using the output. A missing input can fail after earlier tiles have been written.

The [practice workbench](/scientific/registered/#patches) saves at most 128 patch descriptions. The [example result](/measurements/v1/registered-result.zip) contains 12 patches for the small reflected GSF. `patches.npy` holds an input and validity plane for each patch. `stitch.npy` holds the stitched output and weights. Open `measurement.json` for the geometry. Run `node readback.ts registered-result` after unpacking that ZIP into `registered-result`. It verifies the control geometry and totals. The embedded inputs reproduce these deterministic predictions. Verification cannot establish the accuracy of an external model.
