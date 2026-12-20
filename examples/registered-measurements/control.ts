import { strict as assert } from 'node:assert'
import { MemorySource } from 'purejsimage'
import {
  collectPredictions,
  coordinateFrame,
  fitRegistration,
  mapPoint,
  ownedPatchPoint,
  planPatches,
  planRegisteredSpectrum,
  readPatches,
} from 'purejsimage/analysis/measurements/registered'
import { createEdaxReader } from 'purejsimage/scientific/readers/edax'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'
import { controlFit, controlPatches, detectorWindows, examplePair, particle } from './sample.ts'

const bytes = examplePair()
function resource(name: string, data: Uint8Array) {
  return { id: name, name, source: new MemorySource(data) }
}
const microscope = await gsfReader.open({ primary: resource('image.gsf', bytes.image) })
const detector = await createEdaxReader({
  spectrum: { name: 'map.spc' },
  imageParameters: { name: 'field.ipr' },
}).open({
  primary: resource('map.spd', bytes.spd),
  companions: {
    async resolve(request) {
      if (request.kind !== 'role') return
      if (request.relativeName === 'map.spc') return resource('map.spc', bytes.spc)
      if (request.relativeName === 'field.ipr') return resource('field.ipr', bytes.ipr)
    },
  },
})
const image = await microscope.openDataset('surface')
const dataset = await detector.openDataset('map')
const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const source = { ...plane, sourceId: 'image.gsf', datasetId: 'surface' }
const binding = { ...plane, sourceId: 'map.spd', datasetId: 'map', seriesAxis: 'energy' }
const fit = fitRegistration(
  coordinateFrame(image.descriptor, source),
  coordinateFrame(dataset.descriptor, binding),
  controlFit,
)
assert.equal(fit.checkpoints.rms, 0)

const patches = await planPatches(image, { ...controlPatches, binding: source })
const rebuilt = await collectPredictions(patches, readPatches(image, patches), {
  kind: 'scores',
  policy: 'core',
})
assert.equal(rebuilt.covered, 80)
for (let p = 0; p < 80; p++)
  assert.equal(
    rebuilt.data[p],
    new DataView(bytes.image.buffer).getFloat32(bytes.image.length - 320 + p * 4, true),
  )

// A predictor returns one label per input pixel, including padding. Validity is separate.
const detections: { x: number; y: number }[] = []
async function* predict() {
  for await (const patch of readPatches(image, patches)) {
    const local = mapPoint(patch.fromBase, { x: 4, y: 4 })
    const point = ownedPatchPoint(patches, patch.index, local, patch.valid)
    if (point) detections.push(point)
    yield {
      id: patch.id,
      index: patch.index,
      data: Uint8Array.from(patch.data, (n) => Number(n >= 128)),
      valid: patch.valid,
    }
  }
}
const labels = await collectPredictions(patches, predict(), { kind: 'labels', policy: 'core' })
assert.deepEqual(detections, [{ x: 4, y: 4 }])
const hits = [...labels.data.keys()].filter((p) => labels.data[p] === 1)
const xs = hits.map((p) => p % labels.width),
  ys = hits.map((p) => Math.floor(p / labels.width))
const x = Math.min(...xs),
  y = Math.min(...ys)
const geometry = {
  kind: 'rectangle',
  x,
  y,
  width: Math.max(...xs) + 1 - x,
  height: Math.max(...ys) + 1 - y,
}
assert.deepEqual(geometry, { kind: 'rectangle', x: 2, y: 2, width: 4, height: 4 })
const plan = planRegisteredSpectrum({ dataset, binding }, fit.registration, {
  roi: { ...particle, coordinateSpace: 'pixel', units: undefined, geometry },
  windows: detectorWindows,
})
const mask = new Uint8Array(20)
for (const row of plan.region.masks()) mask.set(row.data, 5 * row.y + row.x)
const indices = [...mask.keys()].filter((i) => mask[i]).map((i) => [i % 5, Math.floor(i / 5)])
const result = await plan.run()
assert.deepEqual(indices, [
  [2, 1],
  [3, 1],
  [2, 2],
  [3, 2],
])
assert.deepEqual([...result.spectrum], [704, 44])
// The GSF starts at the field edge (0.5, 0.5) µm. Pixel boundaries [2, 6)
// therefore represent [2.5, 6.5) µm on both axes.
const physical = planRegisteredSpectrum({ dataset, binding }, fit.registration, {
  roi: particle,
  windows: detectorWindows,
})
assert.deepEqual([...physical.region.masks()], [...plan.region.masks()])
assert.deepEqual((await physical.run()).spectrum, result.spectrum)
console.log(
  JSON.stringify({
    indices,
    mask: [...mask],
    spectrum: [...result.spectrum],
    identityPixels: rebuilt.covered,
    geometry,
  }),
)
