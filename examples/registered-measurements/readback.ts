// Run with Node 24 or later and a result directory, such as pairs/A/result.
import { strict as assert } from 'node:assert'
import { readMeasurementDirectory } from 'purejsimage/analysis/measurements/node'
import {
  openRegisteredBundle,
  verifyRegisteredMeasurement,
} from 'purejsimage/analysis/measurements/registered'

const files = await readMeasurementDirectory(process.argv[2] ?? 'registered-result')
const report = await verifyRegisteredMeasurement(files, { mode: 'subset' })
assert(report.verified)
const {
  arrays,
  prepared: { job },
  summary,
} = await openRegisteredBundle(files)
const { x, y, width } = job.region.bounds
const positions = []
for (let i = 0; i < arrays.mask.length; i++) {
  if (arrays.mask[i]) positions.push([x + (i % width), y + Math.floor(i / width)])
}
assert.deepEqual(positions, [
  [2, 1],
  [3, 1],
  [2, 2],
  [3, 2],
])
assert.deepEqual([...arrays.spectrum], [704, 44])
assert.equal(summary.patches?.covered, 80)
assert.equal(summary.patches.positive, 16)
console.log(
  JSON.stringify({
    positions,
    windows: summary.windows,
    firstPatch: job.patches?.geometry[0],
    verified: true,
  }),
)
