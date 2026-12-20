import { readFileSync } from 'node:fs'
import { storeZip } from '../docs-astro/src/scripts/measurements/archive.ts'
import { allendeRequest } from '../examples/registered-measurements/allende-request.ts'
import {
  controlFit,
  controlPatches,
  detectorWindows,
  examplePair,
  particle,
} from '../examples/registered-measurements/sample.ts'
import {
  createRegisteredBundle,
  openRegisteredMeasurement,
  verifyRegisteredMeasurement,
} from '../src/analysis/registered/index.ts'
import { tiffCodec } from '../src/codec-entries/tiff.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { MemorySource } from '../src/source.ts'
import { mlaExample } from '../tests/helpers/mla.ts'

// Each generated image pixel in A covers five by five of these finer samples.
export async function tiledMicroscope() {
  const width = 50,
    height = 40
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const inside = x >= 10 && x < 30 && y >= 10 && y < 30
      data[i] = (inside ? 192 : 25) + ((17 * x + 11 * y + 3 * x * y) % 41)
      data[i + 1] = (x - 36) ** 2 + (y - 14) ** 2 < 81 ? 220 : 40 + y
      data[i + 2] = x * 5
    }
  return createNodeImageLibrary([tiffCodec])
    .fromRaw(data, { width, height, format: 'rgb8' })
    .tiff({ layout: 'tiles', tileWidth: 16, tileHeight: 16 })
    .toUint8Array()
}

export async function registeredSiteSamples() {
  const entries = new Map<string, Uint8Array>()
  const { image, spd, spc, ipr } = examplePair()
  const session = await openRegisteredMeasurement({
    kind: 'edax',
    source: new MemorySource(spd),
    image: { reader: gsfReader, source: new MemorySource(image) },
    spectrum: new MemorySource(spc),
    imageParameters: { name: 'field.ipr', source: new MemorySource(ipr) },
  })
  try {
    const pair = session.inspection.pairs[0]
    if (!pair) throw new Error('Expected the control pair')
    const { channels: _channels, kind: _kind, dtype: _dtype, ...grid } = controlPatches
    const request = {
      schemaVersion: 1,
      operation: 'registered-spectrum',
      imageDataset: pair.imageDataset,
      detectorDataset: pair.detectorDataset,
      alignment: {
        kind: 'landmarks',
        direction: 'image-to-detector',
        pairId: pair.pairId,
        ...controlFit,
      },
      recipe: { roi: particle, windows: detectorWindows },
      patches: { ...grid, channel: 0, policy: 'core', threshold: 128 },
    }
    const plan = await session.plan(request)
    const output = await createRegisteredBundle(await session.run(plan, { embedSubset: true }))
    if (
      output.summary.total !== 748 ||
      !(await verifyRegisteredMeasurement(output.files, { mode: 'subset' })).verified
    )
      throw new Error('Unexpected registered control')
    entries.set('registered-result.zip', storeZip(output.files))
    const controls = new Map<string, Uint8Array>([
      ['A/image.gsf', image],
      ['A/map.spd', spd],
      ['A/map.spc', spc],
      ['A/field.ipr', ipr],
      ['A/request.json', new TextEncoder().encode(JSON.stringify(request, null, 2))],
    ])
    const { xpoints, jkf } = mlaExample()
    controls.set('points.xpoints', xpoints)
    controls.set('points.jkf', jkf)
    controls.set('fibtof.h5', readFileSync('tests/fixtures/scientific-containers/fibtof.h5'))
    controls.set(
      'allende-request.json',
      new TextEncoder().encode(JSON.stringify(allendeRequest, null, 2)),
    )
    for (const name of [
      'sample',
      'control',
      'prepare',
      'batch',
      'readback',
      'stream',
      'points',
      'peaks',
      'allende',
      'allende-request',
    ]) {
      controls.set(`${name}.ts`, readFileSync(`examples/registered-measurements/${name}.ts`))
    }
    entries.set('registered-example.zip', storeZip(controls))
    entries.set('registered-tiles.tif', await tiledMicroscope())
    return entries
  } finally {
    await session.close()
  }
}
