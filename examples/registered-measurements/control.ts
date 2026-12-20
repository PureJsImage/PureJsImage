import { strict as assert } from 'node:assert'
import { normalizeRoi } from 'purejsimage/analysis/roi'
import { normalizeScientificDatasetDescriptor } from 'purejsimage/scientific'

const microscope = normalizeScientificDatasetDescriptor({
  schemaVersion: 1,
  axes: [
    { id: 'x', kind: 'space', length: 10, coordinates: { type: 'index' } },
    { id: 'y', kind: 'space', length: 8, coordinates: { type: 'index' } },
  ],
  sampleType: 'uint8',
  components: [{ id: 'image', kind: 'intensity' }],
  capabilities: {
    regionReads: true,
    resolutionLevels: false,
    planeReads: { kind: 'any-axis-pair' },
  },
})
const roi = normalizeRoi(
  {
    schemaVersion: 1,
    id: 'particle',
    axisIds: ['x', 'y'],
    fixedIndices: [],
    coordinateSpace: 'pixel',
    geometry: { kind: 'rectangle', x: 2, y: 2, width: 4, height: 4 },
  },
  microscope,
)
const region = roi.geometry
if (region.kind !== 'rectangle') throw new Error('Expected rectangle')
const image = Uint8Array.from({ length: 80 }, (_, p) => p)
const rebuilt = new Uint8Array(image.length)
// Six-wide overlapping patches. Each owns four columns.
for (let start = 0; start < 10; start += 4) {
  for (let y = 0; y < 8; y++) {
    const patch = image.slice(y * 10 + start, y * 10 + Math.min(start + 6, 10))
    rebuilt.set(patch.subarray(0, 4), y * 10 + start)
  }
}
assert.deepEqual(rebuilt, image)
const mask = new Uint8Array(20)
const indices: number[][] = []
let a = 0
let b = 0
for (let j = 0; j < 4; j++) {
  for (let i = 0; i < 5; i++) {
    const x = 10 - 2 * (i + 0.5)
    const y = 2 * (j + 0.5)
    if (
      x < region.x ||
      x >= region.x + region.width ||
      y < region.y ||
      y >= region.y + region.height
    )
      continue
    indices.push([i, j])
    mask[5 * j + i] = 1
    a += 100 * j + 10 * i + 1
    b += 1 + i + 5 * j
  }
}
assert.deepEqual(indices, [
  [2, 1],
  [3, 1],
  [2, 2],
  [3, 2],
])
assert.deepEqual([a, b], [704, 44])
console.log(
  JSON.stringify({ indices, mask: [...mask], spectrum: [a, b], identityPixels: rebuilt.length }),
)
