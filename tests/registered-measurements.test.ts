import { expect, it } from 'vitest'
import {
  calibratedRegistration,
  composeRegistration,
  coordinateFrame,
  fitRegistration,
  identityRegistration,
  inspectRegistration,
  inverseAffine,
  type LandmarkFit,
  landmarkSensitivity,
  mapPoint,
  physicalAxes,
  planRegisteredRegion,
  planRegisteredSpectrum,
  registerFrames,
  reverseRegistration,
} from '../src/analysis/registered/index.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../src/scientific/dataset.ts'
import { packedSpectra } from '../src/scientific/spectra-source.ts'

function grid(width: number, height: number, counts = false, calibrated = true) {
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      {
        id: 'x',
        kind: 'space',
        length: width,
        unit: 'um',
        coordinates: { type: 'linear', origin: counts ? 9.5 : 0.5, step: counts ? -2 : 1 },
      },
      {
        id: 'y',
        kind: 'space',
        length: height,
        unit: 'um',
        coordinates: { type: 'linear', origin: counts ? 1 : 0.5, step: counts ? 2 : 1 },
      },
      ...(counts
        ? [
            {
              id: 'energy',
              kind: 'spectral',
              length: 2,
              ...(calibrated
                ? { unit: 'keV', coordinates: { type: 'linear', origin: 2, step: -1 } }
                : { coordinates: { type: 'index' } }),
            },
          ]
        : []),
    ],
    sampleType: 'uint16',
    components: [{ id: 'data', kind: 'scalar', unit: 'counts' }],
    noDataValue: 65535,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
    },
  })
}
const binding = {
  sourceId: 'A',
  datasetId: 'image',
  displayAxes: ['x', 'y'],
  fixedIndices: [],
} as const
const detector = { ...binding, datasetId: 'map', seriesAxis: 'energy' }
const image = coordinateFrame(grid(10, 8), binding)
function acquisition(calibrated = true, masked = -1) {
  const descriptor = grid(5, 4, true, calibrated)
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const { x, y, width, fixedIndices } = normalizeScientificPlaneReadRequest(descriptor, request)
      const data = new Uint8Array(width * 2)
      for (let p = 0; p < width; p++) {
        const i = x + p
        new DataView(data.buffer).setUint16(
          p * 2,
          5 * y + i === masked
            ? 65535
            : fixedIndices[0]?.index
              ? 1 + i + 5 * y
              : 100 * y + 10 * i + 1,
        )
      }
      yield {
        x,
        y,
        width,
        height: 1,
        data,
        stride: width * 2,
        format: { sampleType: 'uint16', channels: 1, planar: false },
      }
    },
  }
  return { dataset, binding: detector }
}
const target = acquisition()
const frame = coordinateFrame(target.dataset.descriptor, detector)
const supplied = { kind: 'supplied', reference: 'test fixture' } as const
const forward = registerFrames(image, frame, [-0.5, 0, 5, 0, 0.5, 0], supplied)
const roi = {
  schemaVersion: 1,
  id: 'particle',
  axisIds: ['x', 'y'],
  fixedIndices: [],
  coordinateSpace: 'pixel',
  geometry: { kind: 'rectangle', x: 2, y: 2, width: 4, height: 4 },
}
const windows = [
  { name: 'both', from: 1, to: 2, unit: 'keV' },
  { name: 'first', from: 2, to: 2, unit: 'keV' },
  { name: 'last', from: 1, to: 1, unit: 'bin' },
]
const recipe = { roi, windows }
const pairs = [
  { from: { x: 0, y: 0 }, to: { x: 5, y: 0 } },
  { from: { x: 10, y: 0 }, to: { x: 0, y: 0 } },
  { from: { x: 0, y: 8 }, to: { x: 5, y: 4 } },
  { from: { x: 10, y: 8 }, to: { x: 0, y: 4 } },
]
const fit: LandmarkFit = { model: 'affine', reflected: true, pairs }
function indices(region: ReturnType<typeof planRegisteredRegion>) {
  const result = []
  for (const { x, y, data } of region.masks())
    for (let i = 0; i < data.length; i++) if (data[i]) result.push(y * 5 + x + i)
  return result
}
it('maps centers, retains shifted origins, checks path endpoints and clips intermediate domains', () => {
  expect(mapPoint(physicalAxes(frame), { x: 0.5, y: 0.5 })).toEqual({ x: 9.5, y: 1 })
  expect(calibratedRegistration(image, frame, 'same stage').forward).toEqual([
    -0.5, 0, 5.25, 0, 0.5, 0,
  ])
  expect(mapPoint(forward.forward, { x: 3, y: 5 })).toEqual({ x: 3.5, y: 2.5 })
  expect(mapPoint(reverseRegistration(forward).forward, { x: 3.5, y: 2.5 })).toEqual({ x: 3, y: 5 })
  expect(composeRegistration(forward, reverseRegistration(forward)).forward).toEqual(
    identityRegistration(image).forward,
  )
  expect(() => composeRegistration(forward, forward)).toThrow(/mismatch/)
  const crop = registerFrames(image, frame, [1, 0, 0, 0, 1, 0], supplied)
  const clipped = composeRegistration(crop, reverseRegistration(crop))
  const region = planRegisteredRegion(clipped, roi)
  expect(region.contains(5, 3)).toBe(false)
  expect(region.clipped).toBe(true)
  expect(
    planRegisteredRegion(forward, {
      ...roi,
      geometry: { ...roi.geometry, x: 0, y: 0, width: 10, height: 8 },
    }).clipped,
  ).toBe(false)
  expect(() => registerFrames(image, frame, [1, 0, 5, 0, 1, 0], supplied)).toThrow(/overlap/)
  expect(() => inverseAffine([1, 2, 3, 2, 4, 5])).toThrow(/Singular/)
  expect(inverseAffine([1e-200, 0, 0, 0, 1e-200, 0])[0]).toBe(1e200)
  expect(() => coordinateFrame(target.dataset.descriptor, binding)).toThrow(/energy/)
  expect(() =>
    planRegisteredSpectrum(
      { ...target, binding: { ...detector, sourceId: 'wrong' } },
      forward,
      recipe,
    ),
  ).toThrow(/mismatch/)
})
it('requires the ROI to name a fixed non-singleton plane even when the selected index is zero', () => {
  function volume(length: number) {
    const base = grid(10, 8)
    const descriptor = normalizeScientificDatasetDescriptor({
      ...base,
      levels: undefined,
      axes: [...base.axes, { id: 'z', kind: 'space', length, coordinates: { type: 'index' } }],
    })
    return identityRegistration(
      coordinateFrame(descriptor, { ...binding, fixedIndices: [{ axisId: 'z', index: 0 }] }),
    )
  }
  const stack = volume(3)
  expect(() => planRegisteredRegion(stack, roi)).toThrow(/Missing fixed index for axis z/)
  const fixed = { ...roi, fixedIndices: [{ axisId: 'z', index: 0 }] }
  expect(planRegisteredRegion(stack, fixed).contains(2, 2)).toBe(true)
  expect(planRegisteredRegion(volume(1), roi).contains(2, 2)).toBe(true)
})
it('preserves a one-pixel footprint far from the destination origin', () => {
  const single = coordinateFrame(grid(1, 1), binding)
  const large = coordinateFrame(grid(2e9, 2e9), binding)
  const local = registerFrames(single, large, [1, 0, 1e9, 0, 1, 1e9], supplied)
  expect(local.footprint).toEqual([
    { x: 1e9, y: 1e9 },
    { x: 1e9 + 1, y: 1e9 },
    { x: 1e9 + 1, y: 1e9 + 1 },
    { x: 1e9, y: 1e9 + 1 },
  ])
  expect(() => registerFrames(single, large, [1, 0, 2e9, 0, 1, 1e9], supplied)).toThrow(/overlap/)
})
it('fits two explicit models with independent checkpoints and rejects reuse and weak geometry', () => {
  const checkpoint = { role: 'checkpoint', from: { x: 2, y: 2 }, to: { x: 3, y: 1 } } as const
  for (const model of ['similarity', 'affine'] as const) {
    const result = fitRegistration(image, frame, { ...fit, model, pairs: [...pairs, checkpoint] })
    expect(result.registration.forward).toEqual(forward.forward)
    expect(result.training.rms).toBe(0)
    expect(result.checkpoints.rms).toBe(1)
    expect(result.minimal).toBe(false)
  }
  expect(fitRegistration(image, frame, { ...fit, pairs: pairs.slice(0, 3) }).minimal).toBe(true)
  expect(() => fitRegistration(image, frame, { ...fit, reflected: false })).toThrow(/reflection/)
  expect(() => fitRegistration(image, frame, { ...fit, pairs: [...pairs, ...pairs] })).toThrow(
    /Repeated/,
  )
  expect(() =>
    fitRegistration(image, frame, {
      ...fit,
      pairs: [...pairs.slice(0, 2), { from: { x: 5, y: 1e-9 }, to: { x: 2.5, y: 0 } }],
    }),
  ).toThrow(/Collinear/)
})
it('keeps off-axis checkpoints accurate for thin but resolvable affine landmark sets', () => {
  const plane = coordinateFrame(grid(2000, 2000), binding)
  const points = [
    { x: 0, y: 0 },
    { x: 1000, y: 1000 },
    { x: 250, y: 250.0005 },
    { x: 580, y: 580.0002 },
    { x: 100, y: 900, role: 'checkpoint' },
  ] as const
  for (const swap of [false, true]) {
    for (const matrix of [
      [1, 0, 0, 0, 1, 0],
      [0.6, 0.8, 100, -0.8, 0.6, 900],
      [1.25, -0.125, 50, 0.25, 0.875, 100],
    ] as const) {
      const result = fitRegistration(plane, plane, {
        model: 'affine',
        reflected: swap,
        pairs: points.map(({ x, y, ...role }) => ({
          from: swap ? { x: y, y: x } : { x, y },
          to: mapPoint(matrix, { x, y }),
          ...role,
        })),
      })
      expect(result.condition).toBeGreaterThan(1e6)
      expect(result.training.rms).toBeLessThan(1e-10)
      expect(result.checkpoints.maximum).toBeLessThan(1e-6)
    }
  }
})
it('selects original half-open edges and inclusive polygon edges under reflection across every tile split', async () => {
  for (const tileWidth of [1, 2, 3, 50]) {
    const plan = planRegisteredSpectrum(target, forward, recipe, { tileWidth })
    expect(indices(plan.region)).toEqual([7, 8, 12, 13])
    const result = await plan.run()
    expect([...result.spectrum]).toEqual([704, 44])
    expect(result.totals.map((w) => w.counts)).toEqual([748, 704, 44])
    expect(result.included).toBe(4)
    const edge = { ...roi, geometry: { ...roi.geometry, x: 3, y: 3 } }
    expect(indices(planRegisteredRegion(forward, edge, { tileWidth }))).toEqual([7, 8, 12, 13])
    const triangle = {
      ...roi,
      geometry: {
        kind: 'polygon',
        points: [
          { x: 1, y: 1 },
          { x: 7, y: 1 },
          { x: 1, y: 5 },
        ],
      },
    }
    expect(indices(planRegisteredRegion(forward, triangle, { tileWidth }))).toEqual([
      1, 2, 3, 4, 8, 9, 14,
    ])
  }
  expect(() =>
    planRegisteredRegion(forward, { ...roi, geometry: { kind: 'point', point: { x: 1, y: 1 } } }),
  ).toThrow(/rectangle/)
  const shifted = await landmarkSensitivity(image, target, recipe, fit, 0, 1.5)
  expect(shifted.trials.some((t) => t.added.count + t.removed.count > 0)).toBe(true)
})
it('includes only the lower physical edges on swapped axes with unequal signed steps', async () => {
  const stage = {
    ...image,
    axes: [
      { ...image.axes[0], coordinates: { type: 'linear', origin: 101, step: -1.5 } },
      { ...image.axes[1], coordinates: { type: 'linear', origin: -4.75, step: 0.5 } },
    ],
  } as const
  const swap = registerFrames(stage, frame, [0, 0.5, 0.25, 0.5, 0, 0.25], supplied)
  // Center (i, j) is at (101 − 3j, −4.75 + i) µm. Include 92 and exclude 98.
  const region = {
    ...roi,
    coordinateSpace: 'physical',
    units: ['um', 'um'],
    geometry: { kind: 'rectangle', x: 92, y: -3.75, width: 6, height: 1.5 },
  }
  const plan = planRegisteredSpectrum(target, swap, { roi: region, windows })
  expect(indices(plan.region)).toEqual([11, 12, 16, 17])
  expect([...(await plan.run()).spectrum]).toEqual([1064, 60])
})

it('separates clipping by the original image from a detector outside the ROI', async () => {
  const shifted = registerFrames(image, frame, [0.5, 0, 1, 0, 0.5, 0], supplied)
  const part = planRegisteredSpectrum(target, shifted, {
    roi: { ...roi, geometry: { ...roi.geometry, x: -2, y: 0 } },
    windows,
  })
  expect(part.region.clipped).toBe(true)
  expect(indices(part.region)).toEqual([1, 6])
  expect(await part.run()).toMatchObject({
    status: 'partial',
    selected: 2,
    included: 2,
    excluded: 2,
    outsideOverlap: 2,
    outsideRoi: 0,
  })
})

it('skips rows and strip storage when either dimension misses the detector', async () => {
  const height = 2 ** 26
  const tall = coordinateFrame(grid(20, height), binding)
  const region = planRegisteredRegion(
    identityRegistration(tall),
    { ...roi, geometry: { ...roi.geometry, x: 21, y: 0, height } },
    { maxCandidates: 1 },
  )
  expect(region.candidates).toBe(0)
  expect(region.masks().next().done).toBe(true)
  expect(() => region.masks(AbortSignal.abort()).next()).toThrow()

  for (const [x, y] of [
    [20, 0],
    [0, 20],
  ]) {
    const plan = planRegisteredSpectrum(target, forward, {
      ...recipe,
      roi: { ...roi, geometry: { ...roi.geometry, x, y } },
    })
    const result = await plan.run()
    expect(result.status).toBe('empty')
    expect(result.observed).toMatchObject({ calls: 0, decodedSamples: 0, peakOwnedBytes: 24 })
    expect(plan.costs.maximumWorkingBytes).toBe(24)
  }
})

it('separates empty overlap, missing coverage, no-data and uncalibrated bin counts', async () => {
  const empty = await planRegisteredSpectrum(target, forward, {
    roi: { ...roi, geometry: { ...roi.geometry, x: 20 } },
    windows,
  }).run()
  expect(empty.status).toBe('empty')
  expect(empty.totals[0]?.counts).toBeNull()
  const some = await planRegisteredSpectrum(acquisition(true, 7), forward, {
    ...recipe,
    missingRows: [2],
  }).run()
  expect(some).toMatchObject({
    selected: 4,
    included: 1,
    missingCoverage: 2,
    invalid: 1,
    status: 'partial',
  })
  expect([...some.spectrum]).toEqual([131, 9])
  const raw = acquisition(false)
  const mapping = registerFrames(
    image,
    coordinateFrame(raw.dataset.descriptor, detector),
    forward.forward,
    supplied,
  )
  expect(() => planRegisteredSpectrum(raw, mapping, recipe)).toThrow(/calibration/)
  expect(
    (await planRegisteredSpectrum(raw, mapping, { roi, windows: windows.slice(2) }).run()).included,
  ).toBe(4)
  const abort = new AbortController()
  const plan = planRegisteredSpectrum(target, forward, recipe)
  await expect(plan.run({ signal: abort.signal, onSamples: () => abort.abort() })).rejects.toThrow()
  expect((await plan.run()).included).toBe(4)
})
it('requires evidence even on equal grids and refuses ambiguous or vendor-invalid planes', () => {
  const unrelated = coordinateFrame(grid(10, 8), { ...binding, sourceId: 'B' })
  expect(inspectRegistration(image, unrelated)).toMatchObject({ code: 'MISSING_ALIGNMENT' })
  expect(inspectRegistration(image, unrelated, [forward])).toMatchObject({ code: 'FRAME_MISMATCH' })
  expect(inspectRegistration(image, frame, [forward, forward])).toMatchObject({
    code: 'AMBIGUOUS_ALIGNMENT',
  })
  expect(() =>
    registerFrames({ ...image, vendorInvalid: true }, frame, forward.forward, supplied),
  ).toThrow(/Vendor-invalid/)
})

it('identical ratios cannot validate a registration on asymmetric intensities', async () => {
  const proportional = acquisition()
  const dataset: ScientificDataset = {
    descriptor: proportional.dataset.descriptor,
    async *readPlane(request) {
      const { x, y, width, fixedIndices } = normalizeScientificPlaneReadRequest(
        this.descriptor,
        request,
      )
      const data = new Uint8Array(width * 2)
      for (let p = 0; p < width; p++)
        new DataView(data.buffer).setUint16(
          p * 2,
          (1 + x + p + 5 * y) * (fixedIndices[0]?.index ? 1 : 2),
        )
      yield {
        x,
        y,
        width,
        height: 1,
        data,
        stride: width * 2,
        format: { sampleType: 'uint16', channels: 1, planar: false },
      }
    },
  }
  const wrong = registerFrames(image, frame, [0.5, 0, 0, 0, 0.5, 0], supplied)
  const results = []
  for (const r of [forward, wrong]) {
    const plan = planRegisteredSpectrum({ dataset, binding: detector }, r, recipe)
    const { spectrum } = await plan.run()
    results.push([indices(plan.region), [...spectrum]])
  }
  expect(results).toEqual([
    [
      [7, 8, 12, 13],
      [88, 44],
    ],
    [
      [6, 7, 11, 12],
      [80, 40],
    ],
  ])
})

it('checks ranges and extra markers before adding packed counts', async () => {
  for (const fields of [
    { noDataRange: [4, 6] },
    { otherNoDataValues: [5] },
    { validRange: [0, 4] },
  ]) {
    const dataset = {
      ...target.dataset,
      descriptor: normalizeScientificDatasetDescriptor({
        ...target.dataset.descriptor,
        noDataValue: undefined,
        ...fields,
      }),
    }
    packedSpectra.set(dataset, {
      axisId: 'energy',
      readCounts(_x, _y, _first, bins) {
        bins.set([1, 5])
      },
    })
    const plan = planRegisteredSpectrum({ dataset, binding: detector }, forward, recipe)
    expect(await plan.run()).toMatchObject({ selected: 4, invalid: 4, included: 0 })
  }
})

it('counts a decimal energy at an inclusive bound just like its bin index', async () => {
  const descriptor = normalizeScientificDatasetDescriptor({
    ...target.dataset.descriptor,
    axes: target.dataset.descriptor.axes.map((axis) =>
      axis.id === 'energy'
        ? { ...axis, coordinates: { type: 'linear', origin: 0.2, step: 0.1 } }
        : axis,
    ),
  })
  const dataset = { ...target.dataset, descriptor }
  const to = coordinateFrame(descriptor, detector)
  const mapping = registerFrames(image, to, forward.forward, supplied)
  const plan = planRegisteredSpectrum({ dataset, binding: detector }, mapping, {
    roi,
    windows: [
      { name: 'edge', from: 0.3, to: 0.3, unit: 'keV' },
      // The same channel as a program calculates it: 0.30000000000000004.
      { name: 'sum', from: 0.2 + 0.1, to: 0.2 + 0.1, unit: 'keV' },
      { name: 'both', from: 0.2, to: 0.3, unit: 'keV' },
      { name: 'last', from: 1, to: 1, unit: 'bin' },
    ],
  })
  expect((await plan.run()).totals.map((w) => w.counts)).toEqual([44, 44, 748, 44])
  // A saved result of an earlier version left out the channel at the end.
  const saved = planRegisteredSpectrum(
    { dataset, binding: detector },
    mapping,
    { roi, windows: [{ name: 'both', from: 0.2, to: 0.3, unit: 'keV' }] },
    {},
    true,
  )
  expect((await saved.run()).totals[0]?.counts).toBe(704)
})
