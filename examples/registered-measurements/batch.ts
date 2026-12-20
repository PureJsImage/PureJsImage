// One reusable recipe, three independent decisions. A failed input never removes a successful result.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ImageError } from 'purejsimage'
import {
  openRegisteredFiles,
  writeMeasurementDirectory,
} from 'purejsimage/analysis/measurements/node'
import {
  createRegisteredBundle,
  parseRegisteredRequest,
  verifyRegisteredMeasurement,
} from 'purejsimage/analysis/measurements/registered'

const root = process.argv[2] ?? 'pairs'
async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}
const recipe = await json(join(root, 'recipe.json'))
for (const id of ['A', 'B', 'C']) {
  const dir = join(root, id)
  try {
    const request = parseRegisteredRequest(await json(join(dir, 'request.json')))
    const session = await openRegisteredFiles('edax', join(dir, 'map.spd'), {
      image: join(dir, 'image.gsf'),
      spc: join(dir, 'map.spc'),
      ipr: join(dir, 'field.ipr'),
    })
    try {
      const plan = await session.plan({ ...request, recipe })
      const result = await session.run(plan, { embedSubset: true })
      const { files } = await createRegisteredBundle(result)
      const { verified, summary } = await verifyRegisteredMeasurement(files, { mode: 'subset' })
      if (!verified) throw new Error('Replay failed')
      await writeMeasurementDirectory(join(dir, 'result'), files)
      console.log(JSON.stringify({ id, verified, windows: summary.windows }))
    } finally {
      await session.close()
    }
  } catch (error) {
    process.exitCode = 1
    if (error instanceof ImageError)
      console.error(JSON.stringify({ id, code: error.code, reason: error.message }))
    else console.error(JSON.stringify({ id, code: 'IO_ERROR' }))
  }
}
