import sharp from 'sharp'
import { expect, it } from 'vitest'
import { defineBlock, openImage, runMany } from '../src/blocks/node.ts'
import { cite, openCitation } from '../src/cite/node.ts'
import { npyFile } from './helpers/engine-job.ts'
import { files, pixels } from './helpers/second-image.ts'

const high = 1n << 63n
const maximum = 2n * high - 1n
const mixed = npyFile(3, BigUint64Array.of(high, 2n, 3n, 4n, 5n, 2000n))

it('keeps small extrema and writes all digits of large ones in a table and a folder', async () => {
  const result = await openImage(mixed).statistics().table()
  expect(result.row(0)).toMatchObject({ min: 2, mean: Number(high + 2014n) / 6 })
  expect(result.exact).toBe(false)
  expect(result.report).toContain('printedRow')
  expect(result.toJSON().rows[0]).toMatchObject({ min: 2, max: String(high) })
  expect(result.toCSV()).toContain(String(high))
  const many = await runMany([{ name: 'sample.npy', input: mixed }], {
    version: 1,
    steps: [{ statistics: {} }],
  })
  expect(many.rows()[0]?.max).toBe(String(high))
  expect(many.toCSV()).toContain(String(high))
})

it('uses exact sums for a small mean and a small spread', async () => {
  const a = BigInt64Array.of(-high, high - 1n, 3n, 2n)
  const image = openImage(npyFile(2, a))
  expect((await image.statistics().table()).row(0).mean).toBe(1)
  expect((await image.resize({ width: 1 }).pixels()).data[0]).toBe(1)
  const stack = openImage(npyFile([4, 1, 1], a), { axes: ['axis2', 'axis1'], at: { axis0: 'all' } })
  const projected = await stack.project({ method: 'mean' }).pixels()
  expect(projected.data[0]).toBe(1)
  expect(projected.report).not.toContain('calculates in float64')
  expect((await stack.project({ method: 'maximum' }).pixels()).data[0]).toBe(high - 1n)
  const almost = npyFile(2, BigUint64Array.of(maximum - 1n, maximum))
  expect((await openImage(almost).statistics().table()).row(0).populationStandardDeviation).toBe(
    0.5,
  )
})

it('retains whole means across a tile edge and filters on the original extremum', async () => {
  const input = new BigUint64Array(513).fill(maximum)
  input[1] = 0n
  input[0] = high + 1n
  const objects = openImage(npyFile(513, input))
    .threshold({ above: 0 })
    .objects({ measure: 'source' })
  const table = await objects.table()
  expect(table.printedRow(1)).toMatchObject({
    min: String(maximum),
    mean: String(maximum),
    max: String(maximum),
  })
  expect((await objects.keep({ min: { max: Number(high) } }).table()).rowCount).toBe(0)
})

it('preserves adjacent labels through filtering, including their pixels', async () => {
  const data = npyFile(4, BigUint64Array.of(high, high + 1n, high + 1n, 2n))
  const image = openImage(data, { kind: 'labels' }).objects()
  const picture = await image.file()
  expect(picture.exact).toBe(false)
  const colors = await sharp(picture.bytes).raw().toBuffer()
  expect(colors.subarray(0, 3)).not.toEqual(colors.subarray(3, 6))
  expect((await image.table()).toJSON().rows.map((r) => r.label)).toEqual([
    2,
    String(high),
    String(high + 1n),
  ])
  const kept = image.keep({ area: { min: 2 } })
  expect((await kept.table()).printedRow(0).label).toBe(String(high + 1n))
  expect([...(await kept.pixels()).data]).toEqual([0n, high + 1n, high + 1n, 0n])
})

it('does not warn for small samples, exact thresholds or exact differences', async () => {
  const a = npyFile(2, BigInt64Array.of(1n, 2000n))
  const table = await openImage(a).statistics().table()
  expect(table.exact).toBe(true)
  expect(table.report).not.toContain('float64')
  const b = npyFile(2, BigUint64Array.of(high + 1n, high + 2n))
  const result = await pixels({
    data: b,
    inputs: files({ b: npyFile(2, BigUint64Array.of(high, high + 3n)) }),
    steps: [{ calculate: { formula: 'image - b', with: { b: { open: { file: 'b' } } } } }],
  })
  expect([...result.data]).toEqual([1, -1])
  expect(result.exact).toBe(true)
  expect(
    (
      await openImage(b)
        .threshold({ above: Number(high) })
        .pixels()
    ).exact,
  ).toBe(true)
  expect((await openImage(b).pixels({ type: 'float32' })).exact).toBe(false)
  const blurred = await openImage(b).blur({ sigma: 1 }).pixels()
  expect(blurred.exact).toBe(false)
  expect(blurred.report).toContain('float64')
})

it('opens a citation of an exact object maximum again', async () => {
  const result = await cite(mixed, {
    measure: {
      version: 1,
      steps: [{ threshold: { above: 0 } }, { objects: { measure: 'source' } }],
    },
    object: 1,
    column: 'max',
  })
  const [saved] = result.citations
  expect(saved?.value?.value).toBe(String(high))
  expect((await openCitation(JSON.stringify(saved), { file: mixed })).same).toBe('yes')
})

it('draws the boundary between adjacent large labels', async () => {
  const labels = BigUint64Array.from({ length: 48 }, (_, i) => (i % 8 < 4 ? high : high + 1n))
  const image = openImage(npyFile(8, labels), { kind: 'labels' })
  const { data } = await image.outline({ width: 1, color: '#00ff00' }).pixels()
  const edge = (2 * 8 + 3) * 3
  expect([...data.slice(edge, edge + 6)]).toEqual([0, 255, 0, 0, 255, 0])
})

it('reports wide values rounded by a custom block or a merge', async () => {
  const copy = defineBlock({
    name: 'test.copy',
    neighbours: 0,
    parameters: {},
    run(input, output, _, { width, height, stride, start }) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) output[y * width + x] = input[start + y * stride + x] ?? 0
    },
  })
  const image = openImage(mixed)
  expect((await image.use(copy).pixels()).exact).toBe(false)
  expect((await image.merge({ red: 'source' }).pixels()).report).toContain('calculates in float64')
})
