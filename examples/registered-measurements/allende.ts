// Public Allende 69-G acquisition. Inspect the chosen features before using a fit for science.
import { join } from 'node:path'
import {
  openRegisteredFiles,
  writeMeasurementDirectory,
} from 'purejsimage/analysis/measurements/node'
import {
  createRegisteredBundle,
  landmarkSensitivity,
  verifyRegisteredMeasurement,
} from 'purejsimage/analysis/measurements/registered'

const [, , folder, output] = process.argv
if (!folder || !output) throw new Error('Supply the 69-G directory and a new output directory')
const file = (ext: string) => join(folder, `69-G.${ext}`)
const session = await openRegisteredFiles(
  'edax',
  file('spd'),
  {
    image: file('bmp'),
    spc: file('spc'),
    ipr: file('ipr'),
    iprSha256: '53b453651fc572843d8ef98d5323f6a0b79b1f52541fd2ee30744a45eee2e69a',
  },
  { limits: { maxIdentityBytes: 1500000000 } },
)
try {
  const pair = session.inspection.pairs[0]
  if (pair?.pairId !== '3d993170777ed0fd0b16983e29c5f8829dd87b00435ac054eaef7443f2289834')
    throw new Error('Expected the original Allende 69-G pair and companions')
  const { imageDataset, detectorDataset, pairId } = pair
  const point = (x: number, y: number) => ({ x: x + 0.5, y: y + 0.5 })
  // Feature pixels on the backscatter image and on the sum of the native counts.
  const pairs = [
    { from: point(122, 539), to: point(124, 579) },
    { from: point(146, 644), to: point(149, 681) },
    { from: point(456, 538), to: point(452, 577) },
    { from: point(905, 253), to: point(906, 291) },
    { from: point(282, 543), to: point(283, 583), role: 'checkpoint' },
    { from: point(541, 432), to: point(537, 474), role: 'checkpoint' },
    { from: point(168, 433), to: point(168, 466), role: 'checkpoint' },
  ] as const
  const fit = { model: 'similarity', reflected: false, pairs } as const
  const recipe = {
    roi: {
      schemaVersion: 1,
      id: 'crack',
      coordinateSpace: 'pixel',
      axisIds: ['x', 'y'],
      fixedIndices: [],
      geometry: {
        kind: 'polygon',
        points: [
          { x: 514, y: 272 },
          { x: 536, y: 263 },
          { x: 547, y: 275 },
          { x: 524, y: 281 },
        ],
      },
    },
    windows: [
      { name: 'low', unit: 'keV', from: 1.595, to: 1.895 },
      { name: 'high', unit: 'keV', from: 6.195, to: 6.595 },
    ],
  }
  const selected = await session.select(imageDataset, detectorDataset)
  const sensitivity = await landmarkSensitivity(
    selected.from,
    { dataset: selected.detector.dataset, binding: selected.binding },
    recipe,
    fit,
    0,
    4,
  )
  const job = await session.plan({
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset,
    detectorDataset,
    recipe,
    alignment: { kind: 'landmarks', direction: 'image-to-detector', pairId, ...fit },
    patches: {
      size: [24, 24],
      halo: 2,
      overlap: [5, 5],
      extent: { x: 510, y: 259, width: 41, height: 27 },
      spacing: { x: 1, y: 1, unit: 'pixel' },
      channel: 0,
      layout: 'HWC',
      sampling: 'nearest',
      policy: 'core',
      padding: { mode: 'edge' },
    },
  })
  const result = await session.run(job, { embedSubset: true })
  const bundle = await createRegisteredBundle(result)
  const replay = await verifyRegisteredMeasurement(bundle.files, { mode: 'subset' })
  if (!replay.verified) throw new Error('Numeric replay failed')
  await writeMeasurementDirectory(output, bundle.files)
  console.log(
    JSON.stringify({
      fit: job.alignment,
      sensitivity: sensitivity.range,
      summary: bundle.summary,
      observed: result.observed,
    }),
  )
} finally {
  await session.close()
}
