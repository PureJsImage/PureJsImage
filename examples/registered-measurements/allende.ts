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

import { allendeRequest } from './allende-request.ts'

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
  const { imageDataset, detectorDataset, alignment, recipe } = allendeRequest
  const job = await session.plan(allendeRequest)
  const selected = await session.select(imageDataset, detectorDataset)
  const sensitivity = await landmarkSensitivity(
    selected.from,
    { dataset: selected.detector.dataset, binding: selected.binding },
    recipe,
    alignment,
    0,
    4,
  )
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
