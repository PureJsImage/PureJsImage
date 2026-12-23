import { strict as assert } from 'node:assert'
import { MemorySource } from 'purejsimage'
import {
  type ImagePatch,
  type PatchPrediction,
  planPatches,
  readPatches,
  stitchPredictions,
} from 'purejsimage/analysis/measurements/registered'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'
import { controlPatches, examplePair } from './sample.ts'

const doc = await gsfReader.open({
  primary: { id: 'image', source: new MemorySource(examplePair().image) },
})
try {
  const image = await doc.openDataset('surface')
  const plan = await planPatches(
    image,
    {
      ...controlPatches,
      binding: {
        sourceId: 'control-a',
        datasetId: 'surface',
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      },
      spacing: { x: 1e-6, y: 1e-6, unit: 'm' },
    },
    { maxWorkingBytes: 1048576 },
  )

  // Replace classify with an external predictor. Preserve geometry and validity.
  type Predictor = (patch: ImagePatch) => Promise<Uint8Array>
  const classify: Predictor = async (patch) => Uint8Array.from(patch.data, (v) => Number(v >= 128))
  async function* predict(run: Predictor): AsyncGenerator<PatchPrediction> {
    for await (const patch of readPatches(image, plan)) {
      const data = await run(patch)
      yield { id: patch.id, index: patch.index, data, valid: patch.valid }
    }
  }
  let positive = 0
  const { covered, uncovered, workingBytes } = await stitchPredictions(
    plan,
    predict(classify),
    (tile) => {
      // A file or display sink can write this tile at tile.x, tile.y.
      for (let i = 0; i < tile.data.length; i++) {
        if (tile.weights[i] && tile.data[i] === 1) positive++
      }
    },
    { kind: 'labels', policy: 'core', maxWorkingBytes: 1048576 },
  )
  assert.equal(covered, 80)
  assert.equal(uncovered, 0)
  assert.equal(positive, 16)
  console.log(
    JSON.stringify({ covered, uncovered, positive, workingBytes, first: plan.geometry(0) }),
  )
} finally {
  await doc.close?.()
}
