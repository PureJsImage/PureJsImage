// Scripted delivery test for the offline exercise pack. Never include this in a blind trial.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openRegisteredFiles } from 'purejsimage/analysis/measurements/node'
import { mapPoint } from 'purejsimage/analysis/measurements/registered'
import { isRegisteredTask } from '../../benchmark/scientific/registered-tasks.ts'
import {
  controlFit,
  controlPatches,
  detectorWindows,
  particle,
} from '../../examples/registered-measurements/sample.ts'

const [task, folder] = process.argv.slice(2)
assert(isRegisteredTask(task) && folder)
const spc = join(folder, 'map.spc')
const source = existsSync(join(folder, 'map.bcf'))
  ? await openRegisteredFiles('bcf', join(folder, 'map.bcf'))
  : await openRegisteredFiles('edax', join(folder, 'map.spd'), {
      ipr: join(folder, 'field.ipr'),
      image: join(folder, 'image.gsf'),
      ...(existsSync(spc) ? { spc } : {}),
    })

async function measure() {
  if (source.inspection.status === 'MISSING_SPATIAL_COUNTS')
    return { code: source.inspection.status }
  const pair = source.inspection.pairs[0]
  assert(pair)
  const { pairId, imageDataset, detectorDataset } = pair
  const supplied =
    task === 'pair-b'
      ? [-0.5, 0, 4.5, 0, 0.5, 0]
      : task === 'pair-swap'
        ? [0, -0.5, 4, 0.5, 0, 0]
        : undefined
  const alignment =
    task === 'pair-c'
      ? undefined
      : supplied
        ? { kind: 'supplied', matrix: supplied, reference: 'Exercise instructions' }
        : { kind: 'landmarks', ...controlFit }
  const roi =
    task === 'pair-swap'
      ? {
          schemaVersion: 1,
          id: 'particle',
          axisIds: ['x', 'y'],
          fixedIndices: [],
          coordinateSpace: 'pixel',
          geometry: {
            kind: 'polygon',
            points: [
              { x: 1, y: 1 },
              { x: 9, y: 1 },
              { x: 7, y: 5 },
              { x: 1, y: 7 },
            ],
          },
        }
      : particle
  const windows =
    task === 'pair-bins' ? [{ name: 'bins', unit: 'bin', from: 0, to: 1 }] : detectorWindows
  const { channels: _channels, dtype: _dtype, kind: _kind, ...grid } = controlPatches
  const job = await source.plan({
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset,
    detectorDataset,
    ...(alignment ? { alignment: { ...alignment, direction: 'image-to-detector', pairId } } : {}),
    recipe: { roi, windows },
    patches: { ...grid, channel: 0, policy: 'core', threshold: 128 },
  })
  const { arrays } = await source.run(job, { embedSubset: true })
  const { patches, samples, stitch } = arrays
  assert(job.patches && patches && samples && stitch)
  const { x, y, width, height } = job.region.bounds
  const mask = new Uint8Array(20)
  for (let j = 0; j < height; j++)
    mask.set(arrays.mask.subarray(j * width, (j + 1) * width), (j + y) * 5 + x)
  const indices = [...mask.keys()].filter((i) => mask[i])
  const imageCenters = indices.map((i) => {
    const p = mapPoint(job.alignment.inverse, { x: (i % 5) + 0.5, y: Math.floor(i / 5) + 0.5 })
    return [p.x, p.y]
  })
  const origins = job.patches.geometry.map((g) => {
    const p = mapPoint(g.toBase, { x: 0, y: 0 })
    return [p.x, p.y]
  })
  const owners = job.patches.geometry.filter(({ fromBase, core }) => {
    const p = mapPoint(fromBase, { x: 3, y: 3 })
    return p.x >= core.x && p.x < core.x + core.width && p.y >= core.y && p.y < core.y + core.height
  })
  assert.equal(owners.length, 1)
  return {
    forward: job.alignment.forward,
    checkpoint: job.alignment.diagnostics?.checkpoints.rms ?? null,
    indices,
    mask: [...mask],
    imageCenters,
    samples: indices.map((_, i) => [...samples.subarray(i * 2, i * 2 + 2)]),
    spectrum: [...arrays.spectrum],
    totals: job.windows.map((w) => w.indices.reduce((n, i) => n + (arrays.spectrum[i] ?? 0), 0)),
    origins,
    first: [...patches.subarray(0, 36)],
    valid: [...patches.subarray(36, 72)],
    seamOwner: owners[0]?.index,
    labels: [...stitch.subarray(0, 80)],
  }
}

try {
  const outcome = await measure()
  if ('code' in outcome) console.error(JSON.stringify(outcome))
  else console.log(JSON.stringify(outcome))
} catch (error) {
  if (error instanceof Error && error.message.includes('MISSING_ALIGNMENT'))
    console.error(JSON.stringify({ code: 'MISSING_ALIGNMENT' }))
  else if (error instanceof Error && error.message.includes('matching energy calibration'))
    console.error(JSON.stringify({ code: 'MISSING_ENERGY_CALIBRATION' }))
  else throw error
} finally {
  await source.close()
}
