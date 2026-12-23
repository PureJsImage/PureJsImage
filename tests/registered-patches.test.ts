import { expect, it } from 'vitest'
import {
  collectPredictions,
  mapPoint,
  ownedPatchPoint,
  type PatchPrediction,
  type PatchRequest,
  planPatches,
  readPatches,
  stitchPredictions,
} from '../src/analysis/registered/index.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../src/scientific/dataset.ts'

function source(w = 17, h = 13, pyramid = false) {
  let reads = 0,
    released = 0
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      {
        id: 'x',
        kind: 'space',
        length: w,
        unit: 'nm',
        coordinates: { type: 'linear', origin: 7, step: 2 },
      },
      {
        id: 'y',
        kind: 'space',
        length: h,
        unit: 'nm',
        coordinates: { type: 'linear', origin: 20, step: -3 },
      },
    ],
    ...(pyramid
      ? {
          levels: [
            {
              level: 0,
              axisLengths: [
                { axisId: 'x', length: w },
                { axisId: 'y', length: h },
              ],
            },
            {
              level: 1,
              axisLengths: [
                { axisId: 'x', length: 7 },
                { axisId: 'y', length: 7 },
              ],
              axisCoordinates: [
                { axisId: 'x', coordinates: { type: 'linear', origin: 8.5, step: 5 } },
                { axisId: 'y', coordinates: { type: 'linear', origin: 18.5, step: -6 } },
              ],
            },
          ],
        }
      : {}),
    components: [
      { id: 'a', kind: 'scalar' },
      { id: 'b', kind: 'scalar' },
    ],
    sampleType: 'uint16',
    capabilities: {
      regionReads: true,
      resolutionLevels: pyramid,
      planeReads: { kind: 'any-axis-pair' },
    },
  })
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const { x, y, width, height, resolutionLevel } = normalizeScientificPlaneReadRequest(
        descriptor,
        request,
      )
      for (let row = y; row < y + height; row++) {
        const data = new Uint8Array(width * 4)
        const view = new DataView(data.buffer)
        for (let i = 0; i < width; i++) {
          view.setUint16(4 * i, (x + i + row * w + resolutionLevel * 1000) % 65536)
          view.setUint16(4 * i + 2, 200 + x + i)
        }
        reads++
        yield {
          x,
          y: row,
          width,
          height: 1,
          data,
          stride: width * 4,
          format: { channels: 2, planar: false, sampleType: 'uint16' },
          release() {
            released++
          },
        }
      }
    },
  }
  return { dataset, stats: () => ({ reads, released }) }
}
const request: PatchRequest = {
  binding: { sourceId: 'a', datasetId: 'tile', displayAxes: ['x', 'y'], fixedIndices: [] },
  size: [9, 8],
  overlap: [3, 3],
  halo: 1,
  spacing: { x: 1, y: 1, unit: 'pixel' },
  channels: [0],
  layout: 'HWC',
  dtype: 'native',
  kind: 'intensity',
  sampling: 'nearest',
  padding: { mode: 'edge' },
}
const core = { kind: 'scores', policy: 'core' } as const
it('owns every sample exactly once, removes seam duplicates and tolerates bounded reordering', async () => {
  const { dataset, stats } = source()
  const plan = await planPatches(dataset, request, { concurrency: 2 })
  const patches = await collectPatches(readPatches(dataset, plan))
  expect(stats().reads).toBe(stats().released)
  const expected = Array.from({ length: 17 * 13 }, (_, i) => i)
  const first = patches[0],
    second = patches[1]
  if (!first || !second) throw new Error('Expected overlapping patches')
  expect(first.valid[0]).toBe(0)
  expect(first.data[1]).toBe(0)
  expect(ownedPatchPoint(plan, 0, { x: 6.5, y: 2.5 }, first.valid)).toBeUndefined()
  expect(ownedPatchPoint(plan, 1, { x: 2.5, y: 2.5 }, second.valid)).toEqual({ x: 5.5, y: 1.5 })
  const reordered = [second, first, ...patches.slice(2)]
  const result = await collectPredictions(plan, reordered, { ...core, maxReorder: 1 })
  expect([...result.data]).toEqual(expected)
  expect(result.weights.every((n) => n === 1)).toBe(true)
  const mean = await collectPredictions(plan, patches, { kind: 'scores', policy: 'mean' })
  expect([...mean.data]).toEqual(expected)
  expect(Math.max(...mean.weights)).toBeGreaterThan(1)
  const scores = patches.map((p) => ({ ...p, data: new Float32Array(p.data.length).fill(p.index) }))
  const average = await collectPredictions(plan, scores, { kind: 'scores', policy: 'mean' })
  expect(average.data[5]).toBe(0.5)
  expect(average.weights[5]).toBe(2)
  await expect(collectPredictions(plan, reordered, core)).rejects.toThrow(/reorder/)
  await expect(collectPredictions(plan, [first, first], core)).rejects.toThrow(/Duplicate/)
  await expect(collectPredictions(plan, [{ ...first, id: 'bad' }], core)).rejects.toThrow(/Foreign/)
  await expect(collectPredictions(plan, [first], core)).rejects.toThrow(/Missing/)
  await expect(
    collectPredictions(plan, patches, { kind: 'labels', policy: 'mean' }),
  ).rejects.toThrow(/categorical/)
  await expect(
    collectPredictions(plan, [{ ...first, data: new Float32Array(2) }], core),
  ).rejects.toThrow(/geometry/)
  expect((await planPatches(dataset, request)).id).toBe(plan.id)
})
it.each([
  [0, 0, 1.1, 1.1],
  [3, 5, 1.1, 1.3],
  [2, 3, 1.4, 1.3],
])(
  'owns an exact seam once after a round trip at (%i,%i) with steps %f × %f',
  async (x, y, dx, dy) => {
    const { dataset } = source(60, 48)
    const plan = await planPatches(dataset, {
      ...request,
      extent: { x, y, width: 50, height: 40 },
      spacing: { x: dx, y: dy, unit: 'pixel' },
      size: [16, 16],
      overlap: [4, 4],
      halo: 2,
    })
    // The third core on each axis starts at grid position 18, local position 4.
    const seam = { x: x + 18 * dx, y: y + 18 * dy }
    const owner = 2 * plan.columns + 2
    const hits = []
    for await (const patch of readPatches(dataset, plan)) {
      const local = mapPoint(patch.fromBase, seam)
      const hit = ownedPatchPoint(plan, patch.index, local, patch.valid)
      if (hit) hits.push({ index: patch.index, point: hit })
      if (patch.index === owner) {
        const before = { x: 4 - 2 * Number.EPSILON, y: 4 }
        expect(ownedPatchPoint(plan, owner, before, patch.valid)).toBeUndefined()
        patch.valid[4 * 16 + 4] = 0
        expect(ownedPatchPoint(plan, owner, local, patch.valid)).toBeUndefined()
      }
    }
    expect(hits).toEqual([{ index: owner, point: seam }])
  },
)
it('selects anisotropic levels across the transition, remaining in global base coordinates', async () => {
  const { dataset } = source(17, 13, true)
  const physical = { ...request, spacing: { x: 5, y: 6, unit: 'nm' } }
  const plan = await planPatches(dataset, physical)
  expect(plan.request.level.resolutionLevel).toBe(1)
  expect(plan.levelToBase).toEqual([2.5, 0, 0, 0, 2, 0])
  const result = await collectPredictions(plan, readPatches(dataset, plan), core)
  expect(result.data[1]).toBe(1001)
  const finer = await planPatches(dataset, { ...physical, spacing: { x: 4.999, y: 6, unit: 'nm' } })
  expect(finer.request.level.resolutionLevel).toBe(0)
  await expect(
    planPatches(dataset, { ...physical, spacing: { x: 5, y: 6, unit: 'um' } }),
  ).rejects.toThrow(/unit/)
})
it('matches a whole-image linear ramp under bilinear sampling, CHW scale, crop and padding', async () => {
  const { dataset } = source()
  const plan = await planPatches(dataset, {
    ...request,
    extent: { x: 2, y: 3, width: 7, height: 6 },
    spacing: { x: 1.25, y: 1.5, unit: 'pixel' },
    channels: [1, 0],
    size: [13, 11],
    sampling: 'bilinear',
    dtype: 'float32',
    scale: [
      { gain: 0, bias: 4 },
      { gain: 2, bias: 1 },
    ],
    layout: 'CHW',
    padding: { mode: 'constant', value: -1 },
  })
  const [patch] = await collectPatches(readPatches(dataset, plan))
  if (!patch) throw new Error('No patch')
  expect(patch.shape).toEqual([2, 11, 13])
  expect(patch.data[0]).toBe(-1)
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 6; i++) {
      const k = (j + 1) * 13 + i + 1
      const x = 2 + (i + 0.5) * 1.25 - 0.5,
        y = 3 + (j + 0.5) * 1.5 - 0.5
      expect(patch.data[k]).toBe(4)
      expect(patch.data[143 + k]).toBeCloseTo(2 * (x + 17 * y) + 1, 5)
    }
})
it('honors a shifted native overview only when it covers the requested sample centers', async () => {
  const { dataset } = source(14, 14, true)
  const withOffset = (offset: number, point = false, step = 2): ScientificDataset => ({
    ...dataset,
    descriptor: normalizeScientificDatasetDescriptor({
      ...dataset.descriptor,
      axes: ['x', 'y'].map((id) => ({
        id,
        kind: 'space',
        length: 14,
        coordinates: { type: 'index' },
      })),
      levels: [0, 1].map((level) => ({
        level,
        axisLengths: ['x', 'y'].map((axisId) => ({ axisId, length: level === 0 ? 14 : 7 })),
        spatialReference: {
          crs: { kind: 'projected', authority: 'EPSG', code: 3857 },
          pixelInterpretation: point ? 'pixel-is-point' : 'pixel-is-area',
          pixelToModel: level === 0 ? [1, 0, 10, 0, -1, 20] : [step, 0, 10 + offset, 0, -2, 20],
        },
      })),
    }),
  })
  const shifted = withOffset(4)
  const input = { ...request, spacing: { x: 2, y: 2, unit: 'pixel' } }
  expect((await planPatches(shifted, input)).request.level.resolutionLevel).toBe(0)
  const crop = { ...input, extent: { x: 4, y: 0, width: 8, height: 4 } }
  const plan = await planPatches(shifted, crop)
  expect(plan.request.level.resolutionLevel).toBe(1)
  expect(plan.levelToBase).toEqual([2, 0, 4, 0, 2, 0])
  expect(plan.gridToLevel).toEqual([1, 0, 0, 0, 1, 0])
  expect((await planPatches(withOffset(0), crop)).id).not.toBe(plan.id)
  const result = await collectPredictions(plan, readPatches(shifted, plan), core)
  expect([...result.data]).toEqual([1000, 1001, 1002, 1003, 1014, 1015, 1016, 1017])
  const point = await planPatches(withOffset(4, true), {
    ...input,
    binding: { ...request.binding, displayAxes: ['y', 'x'] },
    extent: { x: 0, y: 4, width: 4, height: 8 },
  })
  expect(point.levelToBase).toEqual([2, 0, -0.5, 0, 2, 3.5])
  expect((await planPatches(withOffset(4, false, 0), crop)).request.level.resolutionLevel).toBe(0)
})
it('stays on the base plane if an overview also downsamples a fixed axis', async () => {
  const { dataset } = source(17, 13, true)
  const volume: ScientificDataset = {
    ...dataset,
    descriptor: normalizeScientificDatasetDescriptor({
      ...dataset.descriptor,
      axes: [
        ...dataset.descriptor.axes,
        { id: 'z', kind: 'space', length: 3, coordinates: { type: 'index' } },
      ],
      levels: dataset.descriptor.levels.map((l) => ({
        ...l,
        axisLengths: [...l.axisLengths, { axisId: 'z', length: l.level === 0 ? 3 : 1 }],
      })),
    }),
  }
  for (const index of [0, 2]) {
    const plan = await planPatches(volume, {
      ...request,
      binding: { ...request.binding, fixedIndices: [{ axisId: 'z', index }] },
      spacing: { x: 5, y: 6, unit: 'nm' },
    })
    expect(plan.request.level.resolutionLevel).toBe(0)
  }
})
it('applies component-specific and shared missing markers in selected channel order', async () => {
  const { dataset } = source(4, 1)
  const marked = (scalar: boolean): ScientificDataset => ({
    ...dataset,
    descriptor: normalizeScientificDatasetDescriptor({
      ...dataset.descriptor,
      spatialReference: {
        crs: { kind: 'unknown' },
        pixelInterpretation: 'unspecified',
        noData: scalar
          ? { kind: 'scalar', value: 201 }
          : { kind: 'components', values: [201, 202] },
      },
    }),
  })
  const single = {
    ...request,
    size: [4, 1] as const,
    channels: [1],
    halo: 0,
    overlap: [0, 0] as const,
  }
  const bands = marked(false)
  const plan = await planPatches(bands, single)
  expect((await planPatches(dataset, single)).id).not.toBe(plan.id)
  const out = await collectPredictions(plan, readPatches(bands, plan), core)
  expect([...out.data]).toEqual([200, 201, 0, 203])
  expect([...out.weights]).toEqual([1, 1, 0, 1])
  const shared = marked(true)
  const common = await planPatches(shared, single)
  const result = await collectPredictions(common, readPatches(shared, common), core)
  expect([...result.weights]).toEqual([1, 0, 1, 1])
})
it('pads the last partial cell from the last in-bounds sample and rejects a false valid prediction', async () => {
  const { dataset } = source(10, 1)
  const crop = {
    ...request,
    extent: { x: 2, y: 0, width: 5, height: 1 },
    spacing: { x: 2, y: 1, unit: 'pixel' },
    size: [5, 1] as const,
    halo: 0,
    overlap: [0, 0] as const,
  }
  const plan = await planPatches(dataset, crop)
  const [patch] = await collectPatches(readPatches(dataset, plan))
  if (!patch) throw new Error('No patch')
  expect([...patch.data]).toEqual([3, 5, 5, 5, 5])
  expect([...patch.valid]).toEqual([1, 1, 0, 0, 0])
  expect(patch.reads.samples).toBe(6)
  const result = await collectPredictions(plan, [patch], core)
  expect([...result.weights]).toEqual([1, 1, 0])
  patch.valid[2] = 1
  await expect(collectPredictions(plan, [patch], core)).rejects.toThrow(/padding/)
  await expect(
    planPatches(dataset, { ...crop, spacing: { x: 10, y: 1, unit: 'pixel' } }),
  ).rejects.toThrow(/centers/)
})
it('never pads an excluded ROI value into the predictor or maps a detection past a crop', async () => {
  const { dataset } = source(10, 1)
  const crop = {
    ...request,
    extent: { x: 1, y: 0, width: 5, height: 1 },
    spacing: { x: 3, y: 1, unit: 'pixel' },
    size: [5, 1] as const,
    halo: 0,
    overlap: [0, 0] as const,
  }
  const roi = {
    schemaVersion: 1,
    id: 'inside',
    axisIds: ['x', 'y'],
    fixedIndices: [],
    coordinateSpace: 'pixel',
    geometry: { kind: 'rectangle', x: 1, y: 0, width: 3, height: 1 },
  }
  const masked = await planPatches(dataset, { ...crop, roi })
  const [patch] = await collectPatches(readPatches(dataset, masked))
  if (!patch) throw new Error('No patch')
  expect([...patch.data]).toEqual([2, 0, 0, 0, 0])
  patch.valid[1] = 1
  await expect(collectPredictions(masked, [patch], core)).rejects.toThrow(/masked/)
  const plan = await planPatches(dataset, crop)
  const [unmasked] = await collectPatches(readPatches(dataset, plan))
  if (!unmasked) throw new Error('No patch')
  expect(ownedPatchPoint(plan, 0, { x: 1.5, y: 0.5 }, unmasked.valid)).toEqual({ x: 5.5, y: 0.5 })
  expect(ownedPatchPoint(plan, 0, { x: 1.9, y: 0.5 }, unmasked.valid)).toBeUndefined()
})
it('bounds a huge lazy plan, releases on break and stops on sink cancellation', async () => {
  const { dataset, stats } = source(100000, 100000)
  const options = { ...request, size: [256, 256] as const }
  const plan = await planPatches(dataset, options, { maxWorkingBytes: 2000000 })
  expect(plan.count).toBeGreaterThan(100000)
  expect(stats().reads).toBe(0)
  for await (const _ of readPatches(dataset, plan)) break
  expect(stats().reads).toBeLessThanOrEqual(256)
  expect(stats().released).toBe(stats().reads)
  const abort = new AbortController()
  await expect(
    stitchPredictions(
      plan,
      readPatches(dataset, plan, { signal: abort.signal }),
      () => abort.abort(),
      { ...core, signal: abort.signal },
    ),
  ).rejects.toThrow()
  await expect(collectPredictions(plan, [], core)).rejects.toThrow(/sink/)
  await expect(planPatches(dataset, options, { maxWorkingBytes: 128 })).rejects.toThrow(/budget/)
  await expect(planPatches(dataset, options, { maxPatches: 1 })).rejects.toThrow(/patches/)
  await expect(
    planPatches(dataset, { ...options, kind: 'labels', sampling: 'bilinear' }),
  ).rejects.toThrow(/Labels/)
  const other = await planPatches(dataset, {
    ...options,
    extent: { x: 2, y: 3, width: 5, height: 5 },
  })
  const results: PatchPrediction[] = await collectPatches(readPatches(dataset, other))
  expect((await collectPredictions(other, results, core)).covered).toBe(25)
})

async function collectPatches(source: ReturnType<typeof readPatches>) {
  const patches = []
  for await (const patch of source) patches.push(patch)
  return patches
}

it('rejects an unrelated open dataset even when every axis and component agrees', async () => {
  const first = source(),
    second = source()
  const plan = await planPatches(first.dataset, request)
  await expect(readPatches(second.dataset, plan).next()).rejects.toThrow(/different open dataset/)
  expect(second.stats().reads).toBe(0)
})

it('reuses native tiles only for one iterator and recovers after a cancelled read', async () => {
  const raw = source()
  const abort = new AbortController()
  let interrupt = true
  const dataset: ScientificDataset = {
    descriptor: raw.dataset.descriptor,
    async *readPlane(request) {
      for await (const row of raw.dataset.readPlane(request)) {
        if (interrupt) {
          interrupt = false
          abort.abort()
        }
        yield row
      }
    },
  }
  const tileCache = { size: [6, 5] as const, maxBytes: 600 }
  const cached = await planPatches(dataset, request, { tileCache, concurrency: 2 })
  const direct = await planPatches(dataset, request)
  expect(cached.id).toBe(direct.id)
  await expect(readPatches(dataset, cached, { signal: abort.signal }).next()).rejects.toThrow()
  expect(raw.stats().released).toBe(raw.stats().reads)
  const expected = await collectPredictions(direct, readPatches(dataset, direct), core)
  for (let repeat = 0; repeat < 2; repeat++) {
    const before = raw.stats().reads
    const patches = await collectPatches(readPatches(dataset, cached))
    const cache = patches.at(-1)?.cache
    expect(cache?.peakManagedBytes).toBeLessThanOrEqual(tileCache.maxBytes)
    expect(cache?.hits).toBeGreaterThan(0)
    expect(cache?.evictions).toBeGreaterThan(0)
    expect(raw.stats().reads).toBeGreaterThan(before)
    expect(raw.stats().released).toBe(raw.stats().reads)
    expect((await collectPredictions(cached, patches, core)).data).toEqual(expected.data)
  }
  await expect(
    planPatches(dataset, request, { tileCache: { ...tileCache, maxBytes: 50 } }),
  ).rejects.toThrow(/budget/)
})
