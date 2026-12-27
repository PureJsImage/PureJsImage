import { expect, it } from 'vitest'
import { countValues, percentile } from '../src/blocks/shared/histogram.ts'
import { summarize } from '../src/blocks/statistics/kernel.ts'
import { npyFile } from './helpers/engine-job.ts'
import { files, pixels, table } from './helpers/second-image.ts'

const offset = 2 ** 52
const values = [9, 12, 8, 8, 8, 9, 11, 12, 13, 14, 15, 25, 30, 40, 55, 79]
const doubles = (base: number) =>
  npyFile(
    4,
    Float64Array.from(values, (x) => base + x),
  )
const wide = (base: bigint) => {
  const Type = base < 0n ? BigInt64Array : BigUint64Array
  return npyFile(4, new Type(values.map((x) => base + BigInt(x))))
}

it.each(['otsu', 'li', 'triangle', { deviations: 0.5 }])(
  'keeps both sides of %j after a shift and JSON replay',
  async (rule) => {
    for (const side of ['above', 'below']) {
      const steps = [{ threshold: { [side]: rule } }]
      const original = await pixels({ data: doubles(0), steps })
      expect(new Set(Array.from(original.data, Number)).size).toBe(2)
      // skimage.filters.threshold_triangle gives 10 on these integers.
      if (rule === 'triangle')
        expect(Array.from(original.data, Number)).toEqual(
          values.map((v) => Number(side === 'above' ? v > 10 : v <= 10)),
        )
      for (const data of [doubles(offset), wide(2n ** 63n), wide(-(2n ** 58n))]) {
        const found = await pixels({ data, steps })
        expect(found.data).toEqual(original.data)
        const saved = JSON.stringify(found.steps)
        expect(saved).not.toContain('null')
        expect((await pixels({ data, steps: JSON.parse(saved) })).data).toEqual(original.data)
      }
    }
  },
)

it('refuses a nonfinite automatic threshold before saving it', async () => {
  await expect(
    pixels({
      data: doubles(0),
      steps: [{ threshold: { above: { deviations: Number.MAX_VALUE } } }],
    }),
  ).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringMatching(/threshold.*finite/iu),
  })
})

const reading = { channel: 0, missing: [] }
async function tiled(data: Float64Array, size: number) {
  const scan = summarize(reading)
  for (let x = 0; x < data.length; x += size) {
    const samples = data.subarray(x, x + size)
    scan.add?.({
      data: samples,
      x,
      y: 0,
      width: samples.length,
      height: 1,
      stride: samples.length,
      channels: 1,
    })
  }
  return scan.finish()
}

it('combines tiles around a common origin even after missing samples', async () => {
  const data = Float64Array.from([NaN, ...values], (v) => offset + v)
  const original = await table({ data: doubles(0), steps: [{ statistics: {} }] })
  const expected = original.rows[0]
  for (const width of [1, 3, 17]) {
    const found = await tiled(data, width)
    expect(found.mean).toBe(offset + Number(expected?.mean))
    expect(found.populationStandardDeviation).toBeCloseTo(
      Number(expected?.populationStandardDeviation),
      12,
    )
  }
})

it('keeps unit differences in integer statistics', async () => {
  const data = wide(2n ** 63n)
  const stats = async (data: Uint8Array) =>
    (await table({ data, steps: [{ statistics: {} }] })).rows[0]?.populationStandardDeviation
  expect(await stats(data)).toEqual(await stats(doubles(0)))
})

it('measures the mean inside an object relative to its samples', async () => {
  const data = npyFile(65, new Float64Array(65).fill(offset + 4, 1))
  const result = await table({
    data,
    steps: [{ threshold: { above: 0 } }, { objects: { measure: 'source' } }],
  })
  expect(result.rows[0]?.mean).toBe(offset + 4)
})

it('keeps the low bits of a bin mean', async () => {
  const scan = countValues([reading], false)
  const data = new Float64Array(100).fill(offset + 4)
  scan.add?.({ data, width: 100, height: 1, stride: 100, channels: 1, x: 0, y: 0 })
  expect(percentile(await scan.finish(), 50)).toBe(offset + 4)
})

it.each([1e-180, 1e155])('scales the deviation at %s', async (scale) => {
  const data = npyFile(2, Float64Array.of(scale, 3 * scale))
  const result = await table({ data, steps: [{ statistics: {} }] })
  expect(Number(result.rows[0]?.populationStandardDeviation) / scale).toBeCloseTo(1, 12)
})

it('gives no division advice when every sample is missing', async () => {
  const data = npyFile(2, Float64Array.of(NaN, NaN))
  const { report } = await pixels({ data, steps: [{ threshold: { above: 1 } }] })
  expect(report).toContain('Every sample is missing')
  expect(report).not.toContain('divide by')
})

it.each([{ blur: { sigma: 1 } }, { resize: { width: 2 } }])(
  'adds the offset once after %j',
  async (step) => {
    const apply = async (base: number) =>
      (await pixels({ data: doubles(base), steps: [step] })).data
    const expected = Float64Array.from(Array.from(await apply(0), Number), (v) => v + offset)
    expect(await apply(offset)).toEqual(expected)
  },
)

it('keeps the first sample of a resize cell across input tiles', async () => {
  const data = npyFile(600, new Float64Array(600 * 6).fill(offset + 4))
  const result = await pixels({ data, steps: [{ resize: { width: 1 } }] })
  expect([...result.data]).toEqual([offset + 4])
})

it.each([{ blur: { sigma: 1 } }, { resize: { width: 2 } }])(
  'rounds wide integer samples only after %j',
  async (step) => {
    const base = 2n ** 58n
    const data = wide(base + 15n)
    const centered = await pixels({ data: doubles(15), steps: [step] })
    const shifted = await pixels({ data, steps: [step] })
    expect([...shifted.data]).toEqual([...centered.data].map((x) => Number(base) + Number(x)))
  },
)

it('counts adjacent 64-bit integers as different', async () => {
  for (const base of [2n ** 63n, -(2n ** 58n)]) {
    const result = await table({
      data: wide(base),
      inputs: files({ b: wide(base + 1n) }),
      steps: [{ compare: { with: { open: { file: 'b' } } } }],
    })
    expect(result.rows[0]).toMatchObject({ different: 1, largest: 1, mean: 1 })
  }
})

it('gives equal images similarity one without a complete window', async () => {
  const result = await table({ data: doubles(0), steps: [{ compare: { with: 'source' } }] })
  expect(result.rows[0]?.similarity).toBe(1)
  // With a tolerance the pixels can differ, so there is no number.
  const steps = [{ compare: { with: 'source' as const, tolerance: 1 } }]
  expect((await table({ data: doubles(0), steps })).rows[0]?.similarity).toBeNaN()
})

it('keeps the small differences in a 64-bit color average', async () => {
  const open = { kind: 'color', axes: ['axis1', 'axis0'], at: { axis2: 'all' } } as const
  const steps = [{ resize: { width: 1 } }]
  const rgb = npyFile([8, 8, 3], new BigUint64Array(192).fill(2n ** 63n + 17n))
  expect([...(await pixels({ data: rgb, open, steps })).data]).toEqual(
    Array(3).fill(2n ** 63n + 17n),
  )
  const rgba = npyFile(
    [2, 2, 4],
    Float64Array.from([1, 4, 0, 1].flatMap((x) => [offset + x, 0, 1, 1])),
  )
  expect([...(await pixels({ data: rgba, open, steps })).data]).toEqual([offset + 2, 0, 1, 1])
})

it('distinguishes opposite patterns of low bits in structural similarity', async () => {
  const pattern = (shift: number) =>
    npyFile(
      8,
      BigUint64Array.from({ length: 64 }, (_, i) => 2n ** 63n + BigInt((i + shift) % 2)),
    )
  const result = await table({
    data: pattern(0),
    inputs: files({ b: pattern(1) }),
    steps: [{ compare: { with: { open: { file: 'b' } } } }],
  })
  expect(result.rows[0]?.similarity).toBeLessThan(-0.99)
})

it.each([1e-180, 1e155])('keeps the same deviation across tile sizes at %s', async (scale) => {
  const data = Float64Array.from({ length: 1021 }, (_, i) => ((i * 239) % 1031) * scale)
  const measured = async (size: number) => (await tiled(data, size)).populationStandardDeviation
  const spread = await measured(data.length)
  expect(spread / scale).toBeCloseTo(297.7392637870645, 9)
  expect(await measured(1)).toBe(spread)
  expect(await measured(64)).toBe(spread)
})

it('keeps small samples in object means, projections and box averages', async () => {
  const values = Float64Array.of(1e16, 1, -1e16, 3)
  const data = npyFile(2, values)
  const measured = await table({
    data,
    steps: [{ threshold: { above: -2e16 } }, { objects: { measure: 'source' } }],
  })
  expect(measured.rows[0]?.mean).toBe(1)
  const smaller = await pixels({ data, steps: [{ resize: { width: 1 } }] })
  expect(smaller.data[0]).toBe(1)
  const planes = await pixels({
    data: npyFile([4, 1, 1], values),
    open: { axes: ['axis2', 'axis1'], at: { axis0: 'all' } },
    steps: [{ project: { method: 'mean' } }],
  })
  expect(planes.data[0]).toBe(1)
})

it('retains a small mean across tiles and several scales of cancellation', async () => {
  const data = Float64Array.of(1e40, 1e20, 1, -1e40, -1e20)
  for (const size of [1, 2, 5]) expect((await tiled(data, size)).mean).toBe(0.2)
})

it('keeps small terms across groups of float32 samples', async () => {
  const data = new Float32Array(128 * 64)
  data.set([1e20, 1, -1e20, 3], 4094)
  const result = await table({ data: npyFile(128, data), steps: [{ statistics: {} }] })
  expect(result.rows[0]?.mean).toBe(4 / data.length)
})

it.each([
  [[1, 2 ** -53, 2 ** -110, 0], 0.25000000000000006],
  [[-1, -(2 ** -53), -(2 ** -110), 0], -0.25000000000000006],
  [[1, 2 ** -53, 0, 0], 0.25],
  [[1, 3 * 2 ** -53, 0, 0], 0.2500000000000001],
  [[1, 2 ** -53, 0], 0.33333333333333337],
  [[1, Number.MIN_VALUE, -1, Number.MIN_VALUE], 0],
  [[1, -Number.MIN_VALUE, -1], -0],
] as const)('rounds the mean of %j after division', async (values, expected) => {
  const data = npyFile(values.length, Float64Array.from(values))
  expect((await table({ data, steps: [{ statistics: {} }] })).rows[0]?.mean).toBe(expected)
})

it('keeps a small term in a float32 box across rows and tiles', async () => {
  for (const width of [3, 513]) {
    const data = new Float32Array(width * 2).fill(NaN)
    data[0] = 2 ** 120
    data[1] = 1
    data[data.length - 1] = -(2 ** 120)
    const result = await pixels({ data: npyFile(width, data), steps: [{ resize: { width: 1 } }] })
    expect(result.data).toEqual(Float32Array.of(1 / 3))
  }
})
