// Run once in a new directory. This writer knows the alignment of its own generated arrays.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openRegisteredFiles } from 'purejsimage/analysis/measurements/node'
import { controlFit, controlPatches, detectorWindows, examplePair, particle } from './sample.ts'

const root = process.argv[2] ?? 'pairs'
await mkdir(root)
const { channels: _channels, dtype: _dtype, kind: _kind, ...grid } = controlPatches
const recipe = { roi: particle, windows: detectorWindows }
await writeFile(join(root, 'recipe.json'), JSON.stringify(recipe, null, 2))
for (const id of ['A', 'B', 'C'] as const) {
  const dir = join(root, id)
  await mkdir(dir)
  const bytes = examplePair(id)
  const path = join(dir, 'map.spd')
  const paths = {
    image: join(dir, 'image.gsf'),
    spc: join(dir, 'map.spc'),
    ipr: join(dir, 'field.ipr'),
  }
  await writeFile(path, bytes.spd)
  await writeFile(paths.image, bytes.image)
  await writeFile(paths.spc, bytes.spc)
  await writeFile(paths.ipr, bytes.ipr)
  const session = await openRegisteredFiles('edax', path, paths)
  try {
    const pair = session.inspection.pairs[0]
    if (!pair) throw new Error('Missing generated image or map')
    const { imageDataset, detectorDataset, pairId } = pair
    const common = { pairId, direction: 'image-to-detector' }
    const alignment =
      id === 'A'
        ? { ...common, kind: 'landmarks', ...controlFit }
        : id === 'B'
          ? {
              ...common,
              kind: 'supplied',
              matrix: [-0.5, 0, 4.5, 0, 0.5, 0],
              reference: 'Generated B, origin shifted by 1 um',
            }
          : undefined
    const request = {
      schemaVersion: 1,
      operation: 'registered-spectrum',
      imageDataset,
      detectorDataset,
      alignment,
      recipe,
      patches: { ...grid, channel: 0, policy: 'core', threshold: 128 },
    }
    await writeFile(join(dir, 'request.json'), JSON.stringify(request, null, 2))
  } finally {
    await session.close()
  }
}
