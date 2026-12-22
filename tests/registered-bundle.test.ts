import { createHash } from 'node:crypto'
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
import {
  jsonFile,
  readJson,
  requireFile,
  sealMeasurement,
} from '../src/analysis/measurements/bundle.ts'
import {
  readMeasurementDirectory,
  writeMeasurementDirectory,
} from '../src/analysis/measurements/node.ts'
import { encodeArray } from '../src/analysis/measurements/payload.ts'
import { measurementJson } from '../src/analysis/measurements/request.ts'
import {
  createRegisteredBundle,
  openRegisteredBundle,
  openRegisteredMeasurement,
  type RegisteredSession,
  verifyRegisteredMeasurement,
} from '../src/analysis/registered/index.ts'
import { patchShape } from '../src/analysis/registered/result.ts'
import { normalizeScientificDatasetDescriptor, recordValue } from '../src/scientific/dataset.ts'
import { gsfReader } from '../src/scientific/readers/gsf.ts'
import { MemorySource } from '../src/source.ts'
import { sparseBcf, uncalibratedBcf } from './helpers/bcf.ts'

const { channels: _channels, kind: _kind, dtype: _dtype, ...fields } = controlPatches
const patches = { ...fields, channel: 0, threshold: 128, policy: 'core' }
const recipe = { roi: particle, windows: detectorWindows }
function open({ image, spd, spc, ipr } = examplePair(), reader = gsfReader) {
  return openRegisteredMeasurement({
    kind: 'edax',
    source: new MemorySource(spd),
    spectrum: new MemorySource(spc),
    image: { reader, source: new MemorySource(image) },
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
  expect(plan.region.bounds).toEqual({ x: 2, y: 1, width: 2, height: 2 })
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
  expect(summary).not.toHaveProperty('outsideOverlap')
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

it('replays patch validity from the spatial missing marker without private metadata', async () => {
  const session = await open(examplePair(), {
    ...gsfReader,
    async open(context) {
      const document = await gsfReader.open(context)
      return {
        ...document,
        async openDataset(id, options) {
          const plane = await document.openDataset(id, options)
          return {
            ...plane,
            descriptor: normalizeScientificDatasetDescriptor({
              ...plane.descriptor,
              spatialReference: {
                crs: { kind: 'unknown' },
                pixelInterpretation: 'pixel-is-area',
                pixelToModel: [1, 0, 0, 0, 1, 0],
                noData: { kind: 'scalar', value: 204 },
                metadata: { notes: 'Private field name' },
              },
            }),
          }
        },
      }
    },
  })
  try {
    const result = await session.run(await session.plan(request(session)), { embedSubset: true })
    const { files, summary } = await createRegisteredBundle(result)
    expect(summary.patches).toMatchObject({ positive: 15, covered: 79 })
    expect(new TextDecoder().decode(requireFile(files, 'measurement.json'))).not.toContain(
      'Private field name',
    )
    expect((await verifyRegisteredMeasurement(files, { mode: 'subset' })).verified).toBe(true)
  } finally {
    await session.close()
  }
})

it('plans, saves and replays an image that marks missing samples with NaN', async () => {
  const pair = examplePair()
  // The value 204 occurs once in the example image. Store NaN there instead.
  const pixels = new DataView(pair.image.buffer, pair.image.byteLength - 320)
  for (let p = 0; p < 80; p++)
    if (pixels.getFloat32(p * 4, true) === 204) pixels.setFloat32(p * 4, Number.NaN, true)
  const session = await open(pair, {
    ...gsfReader,
    async open(context) {
      const document = await gsfReader.open(context)
      return {
        ...document,
        async openDataset(id, options) {
          const plane = await document.openDataset(id, options)
          return {
            ...plane,
            descriptor: normalizeScientificDatasetDescriptor({
              ...plane.descriptor,
              noDataValue: Number.NaN,
            }),
          }
        },
      }
    },
  })
  try {
    const plan = await session.plan(request(session))
    expect(plan.image.descriptor.noDataValue).toBe('NaN')
    const { files, summary } = await createRegisteredBundle(
      await session.run(plan, { embedSubset: true }),
    )
    expect(summary.patches).toMatchObject({ positive: 15, covered: 79 })
    const restored = await openRegisteredBundle(files)
    expect(restored.prepared.image.descriptor.noDataValue).toBeNaN()
    for (const mode of ['integrity', 'subset', 'original'] as const)
      expect((await verifyRegisteredMeasurement(files, { mode, source: session })).verified).toBe(
        true,
      )
  } finally {
    await session.close()
  }
})

it('keeps the hashed inputs and subset opt-in fixed while an operation is pending', async () => {
  const a = examplePair()
  const image = { reader: gsfReader, source: new MemorySource(a.image) }
  const imageParameters = { name: 'field.ipr', source: new MemorySource(a.ipr) }
  const opening = openRegisteredMeasurement({
    kind: 'edax',
    source: new MemorySource(a.spd),
    spectrum: new MemorySource(a.spc),
    image,
    imageParameters,
  })
  image.source = new MemorySource(examplePair('C').image)
  imageParameters.source = new MemorySource(new Uint8Array(1))
  const session = await opening
  const req = request(session)
  const options = { embedSubset: false }
  const preview = session.preview(req, options)
  options.embedSubset = true
  expect((await preview).arrays.samples).toBeUndefined()
  options.embedSubset = false
  const saving = session.run(await session.plan(req), options)
  options.embedSubset = true
  const result = await saving
  expect(result.arrays.patches).toBeUndefined()
  const { summary } = await createRegisteredBundle(result)
  expect(summary).toMatchObject({ subset: false, patches: { positive: 16 } })
  await session.close()
})

it('keeps fractional rectangle and closed polygon boundaries in GSF meters', async () => {
  const session = await open()
  try {
    // The full extent reaches the field edges exactly. No part lies outside the image.
    const field = {
      ...particle,
      geometry: { kind: 'rectangle', x: 5e-7, y: 5e-7, width: 1e-5, height: 8e-6 },
    }
    const full = await session.plan({ ...request(session), recipe: { ...recipe, roi: field } })
    expect(full.region).toMatchObject({ clipped: false, selected: 20 })
    const roi = {
      ...particle,
      geometry: { kind: 'rectangle', x: 2e-6, y: 2e-6, width: 3.25e-6, height: 4e-6 },
    }
    const job = await session.plan({ ...request(session), recipe: { ...recipe, roi } })
    // The detector sees x = 9.5 − 2i, y = 1.5 + 2j in µm. Only (3,1) and (3,2) fit.
    const { arrays } = await session.run(job, { embedSubset: true })
    expect(arrays.samples).toEqual(Uint32Array.of(131, 9, 231, 14))
    expect([...arrays.spectrum]).toEqual([362, 23])

    // After a quarter turn, detector index 11 lands at (5.5, 5.5) µm on the sloped edge.
    const points = [
      { x: 1e-6, y: 1e-6 },
      { x: 9e-6, y: 1e-6 },
      { x: 7e-6, y: 5e-6 },
      { x: 1e-6, y: 7e-6 },
    ]
    const polygon = await session.preview({
      ...request(session),
      alignment: {
        kind: 'supplied',
        pairId: job.request.alignment.pairId,
        direction: 'image-to-detector',
        matrix: [0, -0.5, 4, 0.5, 0, 0],
        reference: 'Quarter turn',
      },
      recipe: { ...recipe, roi: { ...roi, geometry: { kind: 'polygon', points } } },
    })
    expect([...polygon.arrays.spectrum]).toEqual([1741, 109])
  } finally {
    await session.close()
  }
})

it('separates native centers beyond image overlap from those outside the ROI', async () => {
  const session = await open()
  const req = request(session)
  const roi = { ...particle, geometry: { ...particle.geometry, x: -1.5e-6, y: 5e-7 } }
  const job = await session.plan({
    ...req,
    alignment: {
      pairId: req.alignment.pairId,
      kind: 'supplied',
      direction: 'image-to-detector',
      matrix: [0.5, 0, 1, 0, 0.5, 0],
      reference: 'shifted detector',
    },
    recipe: { ...recipe, roi },
  })
  const result = await session.run(job, { embedSubset: true })
  expect(result.arrays.mask).toEqual(Uint8Array.of(0, 1, 0, 1))
  const { files } = await createRegisteredBundle(result)
  expect(await verifyRegisteredMeasurement(files, { mode: 'subset' })).toMatchObject({
    verified: true,
    summary: { status: 'partial', included: 2, outsideRoi: 0, outsideOverlap: 2 },
  })
  await session.close()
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
  for (const change of [{ mode: 'integrity' }, { source: b }]) {
    const options = { mode: 'original' as const, source: a }
    const verifying = verifyRegisteredMeasurement(files, options)
    Object.assign(options, change)
    expect(await verifying).toMatchObject({
      mode: 'original',
      verified: false,
      firstDifference: { field: 'source' },
    })
  }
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

it('validates subset inputs before thresholding and reports serializable original mismatches', async () => {
  const session = await open()
  const job = await session.plan(request(session))
  const result = await session.run(job, { embedSubset: true })
  const { files } = await createRegisteredBundle(result)
  // The first 6x6 patch starts at (-1,-1), followed by its 36 validity bits.
  for (const [index, value, saved, message] of [
    [7, Number.NaN, 'NaN', /finite/],
    [36, 1, 1, /padding/],
    [0, Number.NaN, 'NaN', null],
    [7, -0, '-0', null],
  ] as const) {
    const changed = new Map(files)
    const inputs = result.arrays.patches?.slice()
    if (!inputs) throw new Error('expected embedded patches')
    inputs[index] = value
    // A second mismatch in the next patch's invalid top halo must not hide the first.
    inputs[72] = Number.POSITIVE_INFINITY
    changed.set('patches.npy', encodeArray(inputs, patchShape(job)))
    await sealMeasurement(changed, job, result.observed, {})
    const subset = verifyRegisteredMeasurement(changed, { mode: 'subset' })
    if (message) await expect(subset).rejects.toThrow(message)
    else expect((await subset).verified).toBe(true)
    const original = await verifyRegisteredMeasurement(changed, {
      mode: 'original',
      source: session,
    })
    expect(JSON.parse(measurementJson(original))).toMatchObject({
      verified: false,
      firstDifference: { field: 'patches', index, saved, recomputed: 0 },
    })
  }
  await session.close()
})

it('reports unavailable replay separately from bundle integrity', async () => {
  const session = await open()
  const job = await session.plan(request(session))
  const { files } = await createRegisteredBundle(await session.run(job, { embedSubset: true }))
  const receipt = readJson(files, 'measurement.json')
  const implementation = recordValue(receipt.implementation, 'implementation')
  const manifest = jsonFile({
    ...receipt,
    implementation: { ...implementation, implementationVersion: '2.0.0' },
  })
  files.set('measurement.json', manifest)
  files.set(
    'complete.json',
    jsonFile({
      schemaVersion: 1,
      manifest: {
        bytes: manifest.length,
        sha256: createHash('sha256').update(manifest).digest('hex'),
      },
    }),
  )
  expect(await verifyRegisteredMeasurement(files, { mode: 'integrity' })).toMatchObject({
    verified: true,
    replay: { subset: 'incompatible', original: 'incompatible' },
  })
  await expect(verifyRegisteredMeasurement(files, { mode: 'subset' })).rejects.toThrow(
    /implementation version/,
  )
  await session.close()
})

it('rejects impossible detector and patch work even with resealed file digests', async () => {
  const session = await open()
  const job = await session.plan(request(session))
  const result = await session.run(job)
  const { files } = await createRegisteredBundle(result)
  const { observed } = result
  const { work } = observed
  for (const change of [
    { execution: { reads: 0, bytes: 0, largestRead: 0 } },
    { execution: { reads: 16, bytes: 16, largestRead: 1 } },
    { work: { ...work, patches: { ...work.patches, bytes: 999999999 } } },
    { work: { ...work, patches: { ...work.patches, stitchWorkingBytes: 1 } } },
  ]) {
    const changed = new Map(files)
    await sealMeasurement(changed, job, { ...observed, ...change }, {})
    await expect(openRegisteredBundle(changed)).rejects.toThrow(/detector transfers|patch work/)
  }
  await session.close()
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
    if (file === bcf) {
      const job = { ...result.job, image: structuredClone(result.job.image) }
      const identity = job.image.identity.resources[0]?.identity
      if (identity?.kind !== 'content') throw new Error('Expected a BCF content identity')
      Object.assign(identity, { digest: '0'.repeat(64) })
      const changed = new Map(files)
      await sealMeasurement(changed, job, result.observed, {})
      await expect(openRegisteredBundle(changed)).rejects.toThrow(/share a source/)
    } else
      await expect(b.plan({ ...raw, recipe: { roi, windows: detectorWindows } })).rejects.toThrow(
        /calibration/,
      )
    await b.close()
  }
  await partial.close()
})
