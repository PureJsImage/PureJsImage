import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  controlFit,
  controlPatches,
  detectorWindows,
  examplePair,
  particle,
} from '../examples/registered-measurements/sample.ts'
import { requireFile, sealMeasurement } from '../src/analysis/measurements/bundle.ts'
import {
  readMeasurementDirectory,
  writeMeasurementDirectory,
} from '../src/analysis/measurements/node.ts'
import {
  createRegisteredBundle,
  openRegisteredBundle,
  openRegisteredMeasurement,
  type RegisteredSession,
  verifyRegisteredMeasurement,
} from '../src/analysis/registered/index.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { MemorySource } from '../src/source.ts'
import { sparseBcf, uncalibratedBcf } from './helpers/bcf.ts'

const { channels: _channels, kind: _kind, dtype: _dtype, ...fields } = controlPatches
const patches = { ...fields, channel: 0, threshold: 128, policy: 'core' }
const recipe = { roi: particle, windows: detectorWindows }
function open({ image, spd, spc, ipr } = examplePair()) {
  return openRegisteredMeasurement({
    kind: 'edax',
    source: new MemorySource(spd),
    spectrum: new MemorySource(spc),
    image: { reader: gsfReader, source: new MemorySource(image) },
    imageParameters: { name: 'field.ipr', source: new MemorySource(ipr) },
  })
}
function request(session: RegisteredSession) {
  const pair = session.inspection.pairs[0]
  if (!pair) throw new Error('Missing example pair')
  const { pairId, imageDataset, detectorDataset } = pair
  return {
    schemaVersion: 1,
    operation: 'registered-spectrum',
    imageDataset,
    detectorDataset,
    alignment: { kind: 'landmarks', direction: 'image-to-detector', pairId, ...controlFit },
    recipe,
    patches,
  }
}

it('round trips native counts and stitched labels through a v1 project in all verification modes', async () => {
  const session = await open()
  const plan = await session.plan(request(session))
  const preview = await session.preview(request(session), { embedSubset: true })
  expect(preview.verified).toBe(false)
  let hashed = 0
  const result = await session.run(plan, {
    embedSubset: true,
    onIdentityProgress(read, total) {
      expect(read).toBeGreaterThanOrEqual(hashed)
      expect(read).toBeLessThanOrEqual(total)
      hashed = read
    },
  })
  expect(hashed).toBe(session.inspection.costs.identity.bytes)
  expect(preview.arrays).toEqual(result.arrays)
  expect(result.project.sourceReferences).toHaveLength(2)
  expect(plan.costs).toMatchObject({ detectorCalls: 2, transferBytes: 16, ownedArrayBytes: 60 })
  expect(result.observed.work.detector).toMatchObject({
    calls: 2,
    transferBytes: 16,
    peakOwnedBytes: 60,
  })
  expect(result.observed.execution).toMatchObject({ reads: 2, bytes: 16 })
  expect(result.arrays.samples).toEqual(Uint32Array.of(121, 8, 131, 9, 221, 13, 231, 14))
  const { summary, files } = await createRegisteredBundle(result)
  expect(new TextDecoder().decode(requireFile(files, 'values.npy').subarray(10, 128))).toContain(
    "'shape': (2,),",
  )
  expect(summary).toMatchObject({ total: 748, included: 4, patches: { positive: 16, covered: 80 } })
  expect(new TextDecoder().decode(requireFile(files, 'measurement.json'))).not.toContain(
    'field.ipr',
  )
  const dir = await mkdtemp(join(tmpdir(), 'registered job '))
  try {
    const target = join(dir, 'result')
    await writeMeasurementDirectory(target, files)
    const read = await readMeasurementDirectory(target)
    const restored = await openRegisteredBundle(read)
    expect(restored.prepared.job.request.alignment).toEqual(plan.request.alignment)
    for (const mode of ['integrity', 'subset', 'original'] as const) {
      expect(await verifyRegisteredMeasurement(read, { mode, source: session })).toMatchObject({
        verified: true,
        checks: {
          integrity: true,
          subsetRecomputed: mode === 'subset',
          originalContentMatched: mode === 'original',
        },
      })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
    await session.close()
  }
  await expect(session.run(plan)).rejects.toThrow(/Closed/)
})

it('reuses only the physical recipe, with new evidence for shifted B and no fit on C', async () => {
  const a = await open(),
    b = await open(examplePair('B')),
    c = await open(examplePair('C'))
  const req = request(a)
  await expect(b.plan(req)).rejects.toThrow(/PAIR_MISMATCH/)
  const { alignment: _unused, ...noFit } = request(c)
  await expect(c.plan(noFit)).rejects.toThrow(/MISSING_ALIGNMENT/)
  const shifted = request(b)
  const plan = await b.plan({
    ...shifted,
    alignment: {
      pairId: shifted.alignment.pairId,
      kind: 'supplied',
      direction: 'image-to-detector',
      matrix: [-0.5, 0, 4.5, 0, 0.5, 0],
      reference: 'Generated B',
    },
    patches: { ...fields, channel: 0, policy: 'mean' },
  })
  const result = await b.run(plan)
  expect(result.arrays.spectrum).toEqual(Float64Array.of(708, 44))
  const { files } = await createRegisteredBundle(result)
  expect(files.has('samples.npy')).toBe(false)
  await expect(verifyRegisteredMeasurement(files, { mode: 'subset' })).rejects.toThrow(
    /No numeric subset/,
  )
  expect(await verifyRegisteredMeasurement(files, { mode: 'original', source: a })).toMatchObject({
    verified: false,
    firstDifference: { field: 'source' },
  })
  const bytes = examplePair()
  const old = await open(bytes)
  const job = await old.plan(request(old))
  bytes.spc[3840] = 7
  await expect(old.run(job)).rejects.toThrow(/Changed source or companion/)
  const replaced = await open(bytes)
  await expect(replaced.run(job)).rejects.toThrow(/PAIR_MISMATCH/)
})

it('checks a resealed job against geometry, masks, subset samples and predictions', async () => {
  const session = await open()
  const req = request(session)
  await expect(
    session.plan({ ...req, alignment: { ...req.alignment, direction: 'detector-to-image' } }),
  ).rejects.toThrow(/direction/)
  const job = await session.plan(req)
  const result = await session.run(job, { embedSubset: true })
  const { files } = await createRegisteredBundle(result)
  for (const [name, message] of [
    ['mask.npy', /Mask/],
    ['patches.npy', /validity/],
  ] as const) {
    const changed = new Map(files)
    const bytes = Uint8Array.from(requireFile(files, name))
    bytes[bytes.length - 1] = 2
    changed.set(name, bytes)
    await expect(openRegisteredBundle(changed)).rejects.toThrow(/digest/)
    await sealMeasurement(changed, job, result.observed, {})
    await expect(verifyRegisteredMeasurement(changed, { mode: 'subset' })).rejects.toThrow(message)
  }
  const changed = new Map(files)
  const bytes = Uint8Array.from(requireFile(changed, 'samples.npy'))
  bytes[bytes.length - 1] = 10
  changed.set('samples.npy', bytes)
  await sealMeasurement(changed, job, result.observed, {})
  expect(await verifyRegisteredMeasurement(changed, { mode: 'integrity' })).toMatchObject({
    verified: true,
  })
  expect(await verifyRegisteredMeasurement(changed, { mode: 'subset' })).toMatchObject({
    verified: false,
    firstDifference: { field: 'spectrum', index: 1 },
  })
  if (!job.patches) throw new Error('expected geometry')
  for (const copy of [
    { ...job, patches: { ...job.patches, id: 'foreign' } },
    { ...job, alignment: { ...job.alignment, forward: job.alignment.inverse } },
    {
      ...job,
      request: { ...job.request, recipe: { ...recipe, roi: { ...particle, axisIds: ['y', 'x'] } } },
    },
  ]) {
    const altered = new Map(files)
    await sealMeasurement(altered, copy, result.observed, {})
    await expect(openRegisteredBundle(altered)).rejects.toThrow()
  }
})

it('keeps partial BCFs inspectable and requires bin windows without calibration', async () => {
  const bcf = readFileSync('tests/fixtures/scientific-containers/bcf-map.bcf')
  const session = (bytes: Uint8Array) =>
    openRegisteredMeasurement({ kind: 'bcf', source: new MemorySource(bytes) })
  const partial = await session(sparseBcf(bcf))
  expect(partial.inspection).toMatchObject({
    status: 'MISSING_SPATIAL_COUNTS',
    operations: { storedSpectrum: true, rawCounts: false },
  })
  expect(partial.inspection.pairs).toHaveLength(0)
  for (const file of [bcf, uncalibratedBcf(bcf)]) {
    const b = await session(file)
    const { imageDataset, detectorDataset, alignment } = request(b)
    const roi = {
      schemaVersion: 1,
      id: 'area',
      coordinateSpace: 'pixel',
      axisIds: ['x', 'y'],
      fixedIndices: [],
      geometry: { kind: 'rectangle', x: 0, y: 0, width: 2, height: 2 },
    }
    const raw = {
      schemaVersion: 1,
      operation: 'registered-spectrum',
      imageDataset,
      detectorDataset,
      alignment: {
        pairId: alignment.pairId,
        direction: 'image-to-detector',
        kind: 'supplied',
        matrix: [-1, 0, 3, 0, 1, 0],
        reference: 'test reflection',
      },
      recipe: { roi, windows: [{ name: 'test', unit: 'bin', from: 0, to: 1 }] },
    }
    const result = await b.run(await b.plan(raw), { embedSubset: true })
    const { summary, files } = await createRegisteredBundle(result)
    expect(summary).toMatchObject({ total: 70198, windows: [{ counts: 38 }] })
    expect(result.observed.execution.bytes).toBe(0)
    expect((await verifyRegisteredMeasurement(files, { mode: 'subset' })).verified).toBe(true)
    if (file !== bcf)
      await expect(b.plan({ ...raw, recipe: { roi, windows: detectorWindows } })).rejects.toThrow(
        /calibration/,
      )
  }
})
