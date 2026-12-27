import { readFile } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { meaningOf, numbersOf, valuesOf } from '../src/blocks/described.ts'
import { type OpenOptions, openImage } from '../src/blocks/node.ts'
import type { Component } from '../src/blocks/step.ts'
import type { SampleType, Tile } from '../src/engine/types.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificDatasetDescriptor,
} from '../src/scientific/dataset.ts'
import { sampleNoData } from '../src/scientific/scalar-no-data.ts'
import { readNpy } from './support/programs/read-values.ts'

// The file supplies the missing values and valid range. Only the per-row scales need a mock.
type Extra = Partial<
  Pick<ScientificDatasetDescriptor, 'otherNoDataValues' | 'validRange' | 'noDataRange' | 'axes'>
>
const extra = vi.hoisted(() => ({ current: {} as Extra }))
vi.mock('../src/inspect/selection.ts', async (original) => {
  const module = await original<typeof import('../src/inspect/selection.ts')>()
  const selectedDataset: typeof module.selectedDataset = async (...options) => {
    const dataset = await module.selectedDataset(...options)
    const { storage } = dataset
    return {
      descriptor: normalizeScientificDatasetDescriptor({ ...dataset.descriptor, ...extra.current }),
      ...(storage ? { storage } : {}),
      readPlane: (request) => dataset.readPlane(request),
    }
  }
  return { ...module, selectedDataset }
})

const folder = 'tests/fixtures/values/'
const file = `${folder}ranged.nc`
beforeEach(() => {
  extra.current = {}
})
const pixels = (open: OpenOptions = {}) => openImage(file, open).pixels()

describe('more markers and a range of valid numbers', () => {
  it('does not mix rows that have rules of their own', async () => {
    const axis = (id: string, length: number) => ({ id, kind: 'space', length }) as const
    const coordinates = { type: 'index' } as const
    const entries = Array.from({ length: 30 }, (_, i) => ({
      conversion: { scale: i + 1, offset: 0 },
    }))
    extra.current = {
      axes: [
        { ...axis('axis0', 30), coordinates, entries },
        { ...axis('axis1', 40), coordinates },
      ],
    }
    await expect(pixels()).rejects.toThrow(
      'Each position along "axis0" has a scale and an offset of its own',
    )
    const { data } = await pixels({ stored: true })
    // The first value is outside the valid range. Row 1, column 20 has a scale of 2.
    expect(data[0]).toBe(-32768)
    expect(data[15]).toBe(-495)
    expect(data[60]).toBe(-420)
  })

  it('leaves out what netCDF4 leaves out', async () => {
    const right = readNpy(new Uint8Array(await readFile(`${folder}ranged.npy`)))
    const { data, report } = await pixels()
    expect(Array.from(data, Number)).toEqual(Array.from(right.data, Number))
    expect(report).toContain('Numbers in the file outside -500 to 700 count as missing.')
    const known = Array.from(right.data, Number).filter((value) => !Number.isNaN(value))
    // Statistics apply the scale in float64. The pixels above are float32.
    const { finiteCount, min = 0, max = 0 } = (await openImage(file).statistics().table()).row(0)
    expect([finiteCount, Math.fround(min), Math.fround(max)]).toEqual([
      known.length,
      Math.min(...known),
      Math.max(...known),
    ])
  })

  it('writes the marker of the file for a stored number outside the range', async () => {
    const right = readNpy(new Uint8Array(await readFile(`${folder}ranged.npy`))).data
    const { data, components, report } = await pixels({ stored: true })
    expect(components[0]?.missing).toEqual([-32768, -365, 120])
    expect(report).toContain('outside -500 to 700 count as missing and are -32768 here.')
    for (const [i, value] of Array.from(data, Number).entries()) {
      const number = 40 * Math.floor(i / 40) + 7 * (i % 40) - 600
      if (!Number.isNaN(Number(right[i]))) expect(value).toBe(number)
      else expect([-32768, -365, 120]).toContain(value)
    }
    const marked = await openImage(file, { stored: true })
      .threshold({ below: 0 })
      .statistics()
      .table()
    const values = await openImage(file).threshold({ below: 290 }).statistics().table()
    expect(marked.row(0).mean).toBe(values.row(0).mean)
  })
})

const component = (
  conversion?: { scale: number; offset: number },
  missing: readonly number[] = [],
) =>
  ({
    id: 'value',
    kind: 'scalar',
    missing,
    ...(conversion ? { conversion } : {}),
  }) satisfies Component
const tile = (data: Tile['data']): Tile => ({
  ...{ x: 0, y: 0, width: data.length, height: 1, channels: 1, stride: data.length },
  data,
})
const listOf = ({ data }: Tile): (number | bigint)[] => [...data]
const ruleOf = (sampleType: SampleType, fields: Extra) =>
  sampleNoData({ sampleType, levels: [], ...fields }, 0)

describe('the number for a sample outside a range', () => {
  it.each([
    ['int16', [0, 100], new Int16Array([-1, 0, 100, 101]), [-32768, 0, 100, -32768]],
    ['uint8', [0, 100], new Uint8Array([0, 100, 101, 255]), [0, 100, 255, 255]],
    ['int8', [-128, 100], new Int8Array([-128, 101]), [-128, 127]],
    ['uint16', [0, 65535], new Uint16Array([0, 65535]), [0, 65535]],
    ['float32', [0, 1], new Float32Array([-1, 0.5, 2]), [Number.NaN, 0.5, Number.NaN]],
    ['int64', [0, 100], new BigInt64Array([-1n, 5n]), [-(2n ** 63n), 5n]],
    ['uint64', [1, 100], new BigUint64Array([0n, 5n, 101n]), [0n, 5n, 0n]],
  ] as const)('fits %s with the valid range %j', (type, validRange, data, expected) => {
    const made = numbersOf(type, [component()], [ruleOf(type, { validRange })])
    expect(listOf(made.convert(tile(data)))).toEqual(expected)
  })
})

describe('the type of the values', () => {
  const made = (type: SampleType, scale: number, offset: number) =>
    valuesOf(type, [component({ scale, offset })], [ruleOf(type, {})], {
      ranged: false,
      every: [{ scale, offset }],
    })

  it.each([
    ['int16', 0.005, 290, 'float32'],
    ['uint16', 0.0615, 89.62, 'float32'],
    // (1,000,000 / 0.01 + 65,535) steps from 0 are more than the 24 bits of float32.
    ['uint16', 0.01, 1_000_000, 'float64'],
    ['int16', -0.001, 10_000, 'float64'],
    // Two neighbours can get the same float32 after the scale, and the smallest one can become 0.
    ['float32', 0.1, 0, 'float64'],
    ['float32', -1, 0, 'float32'],
    ['float32', 0.1, 5, 'float64'],
    ['int32', 0.5, 0, 'float64'],
  ] as const)('%s x %f + %f exports as %s', (type, scale, offset, expected) => {
    const values = made(type, scale, offset)
    expect(values.type).toBe('float64')
    expect(values.image.compact ? 'float32' : 'float64').toBe(expected)
  })

  it('keeps every step of the numbers', () => {
    for (const [scale, offset] of [
      [0.01, 1_000_000],
      [0.01, 83_000],
      [0.0615, 89.62],
    ] as const) {
      const numbers = Uint16Array.from({ length: 65536 }, (_, i) => i)
      const values = made('uint16', scale, offset)
      const samples = listOf(values.convert(tile(numbers)))
      const output = values.image.compact
        ? samples.map((sample) => Math.fround(Number(sample)))
        : samples
      expect(new Set(output).size).toBe(65536)
    }
  })
})

it('names the rule and the range in the report', () => {
  const text = meaningOf({
    components: [component({ scale: 0.01, offset: -5 })],
    scaled: true,
    numbers: false,
    valid: [1, 200],
  })
  expect(text).toBe(
    'The file stores numbers. Values = 0.01 x number - 5. Numbers in the file outside 1 to 200 count as missing.',
  )
})
