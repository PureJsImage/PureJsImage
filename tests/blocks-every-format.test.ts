import { describe, expect, it } from 'vitest'
import { openImage, type Program, run } from '../src/blocks/index.ts'
import { inspect } from '../src/inspect/index.ts'
import { type RasterSampleType, rasterSampleBytes } from '../src/raster.ts'
import { everyFormat, type OpenedSample } from './support/every-format.ts'
import { fileFacts } from './support/programs/file-facts.ts'

// tests/analysis-every-format.test.ts checks that this list has every reader and codec.
// A new one must give an image here, or have its reason below.
const noImage: Readonly<Record<string, { reason: string; message: string }>> = {
  ...Object.fromEntries(
    [
      ['emsa', 'one spectrum'],
      ['jobin-yvon', 'one spectrum'],
      ['spx', 'one spectrum'],
      ['elid', 'one spectrum for each point'],
      ['opdx', 'one line of heights'],
    ].map(([id, reason]) => [
      `purejsimage/${id}`,
      { reason: `The sample holds ${reason}.`, message: 'There is no unambiguous X/Y image.' },
    ]),
  ),
  'purejsimage/codecs/heif': {
    reason: 'HEIC needs its own import because of patents. No other entry point opens it.',
    message: 'explicit licensing decision',
  },
}

/** Read one plane with a separate loop. Samples are stored with the high byte first. */
async function plain({ dataset, displayAxes, fixedIndices }: OpenedSample) {
  if (!displayAxes) throw Error('The sample has no plane')
  const { axes, components, sampleType, noDataValue, spatialReference } = dataset.descriptor
  const { otherNoDataValues = [], validRange, noDataRange } = dataset.descriptor
  const [low, high] = validRange ?? [-Infinity, Infinity]
  const lowest = typeof low === 'string' ? BigInt(low) : low
  const highest = typeof high === 'string' ? BigInt(high) : high
  const [from, through] = noDataRange ?? [Infinity, -Infinity]
  const { noData } = spatialReference ?? {}
  const [width = 0, height = 0] = displayAxes.map((id) => axes.find((a) => a.id === id)?.length)
  const channels = components.length
  const values: number[] = new Array(width * height * channels).fill(Number.NaN)
  const valid = values.map(() => false)
  const bytes = rasterSampleBytes(sampleType)
  const missing = components.map((_, c) =>
    [
      noDataValue,
      noData?.kind === 'scalar' ? noData.value : noData?.values[c],
      ...otherNoDataValues,
    ]
      .filter((marker) => marker !== undefined)
      .map((marker) => (sampleType === 'float32' ? Math.fround(Number(marker)) : Number(marker))),
  )
  for await (const block of dataset.readPlane({ displayAxes, fixedIndices })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const { planar } = block.format
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++)
        for (let c = 0; c < channels; c++) {
          const at = planar
            ? (c * block.height + y) * block.stride + x * bytes
            : y * block.stride + (x * channels + c) * bytes
          const value = sample(view, at, sampleType)
          const to = ((block.y + y) * width + block.x + x) * channels + c
          values[to] = value
          valid[to] =
            Number.isFinite(value) &&
            !missing[c]?.includes(value) &&
            value >= lowest &&
            value <= highest &&
            !(value >= from && value <= through)
        }
    block.release?.()
  }
  return { width, height, channels, values, valid }
}

function sample(view: DataView, at: number, type: RasterSampleType): number {
  switch (type) {
    case 'uint8':
      return view.getUint8(at)
    case 'int8':
      return view.getInt8(at)
    case 'uint16':
      return view.getUint16(at)
    case 'int16':
      return view.getInt16(at)
    case 'uint32':
      return view.getUint32(at)
    case 'int32':
      return view.getInt32(at)
    case 'int64':
      return Number(view.getBigInt64(at))
    case 'uint64':
      return Number(view.getBigUint64(at))
    case 'float32':
      return view.getFloat32(at)
    case 'float64':
      return view.getFloat64(at)
    default:
      throw Error(`Add ${type} to this test`)
  }
}

/** Boxes and sizes of the groups of touching pixels. */
function groups(mask: readonly boolean[], width: number, height: number) {
  const seen = new Uint8Array(mask.length)
  const found: string[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue
    seen[start] = 1
    const queue = [start]
    let [left, top, right, bottom] = [width, height, 0, 0]
    for (const at of queue) {
      const x = at % width
      const y = (at - x) / width
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++)
        for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++) {
          const next = row * width + column
          if (!mask[next] || seen[next]) continue
          seen[next] = 1
          queue.push(next)
        }
    }
    found.push([left, top, right - left + 1, bottom - top + 1, queue.length].join())
  }
  return found.sort()
}

it('gives a reason only for formats without an image', () => {
  const ids = everyFormat.map(({ id }) => id)
  expect(Object.keys(noImage).filter((id) => !ids.includes(id))).toEqual([])
})

it.each(everyFormat)('$id', async (item) => {
  const { primary, companions } = await item.input()
  const files = {
    reader: item.id,
    ...(primary.name ? { name: primary.name } : {}),
    ...(companions ? { companions } : {}),
  }
  const exception = noImage[item.id]
  if (exception) {
    await expect(openImage(primary.source, files), exception.reason).rejects.toThrow(
      exception.message,
    )
    return
  }

  const direct = await item.open()
  try {
    const { width, height, channels, values, valid } = await plain(direct)
    const first = (direct.y * width + direct.x) * channels
    for (const [i, value] of item.pixels.entries())
      if (Number.isNaN(value)) expect(values[first + i * channels]).toBeNaN()
      else expect(values[first + i * channels]).toBeCloseTo(value, 5)

    // Choose the plane by the names that inspect gives. An ordinary picture has only one.
    const [shown] = (await inspect(primary.source, { ...files, dataset: direct.index })).datasets
    const name = (axis: string) => {
      const position = direct.dataset.descriptor.axes.findIndex(({ id }) => id === axis)
      return shown?.axes[position]?.id ?? axis
    }
    const [across, down] = direct.displayAxes ?? ['', '']
    const others = direct.fixedIndices.map(({ axisId, index }) => [name(axisId), index] as const)
    const picture = shown?.operations.every((operation) => operation === 'preview')
    const choice = {
      ...files,
      ...(picture
        ? {}
        : {
            dataset: direct.index,
            axes: [name(across), name(down)] as const,
            ...(others.length ? { at: Object.fromEntries(others) } : {}),
          }),
    }
    // Without `stored`, a file with a scale gives the values that its numbers stand for.
    const { components, sampleType } = direct.dataset.descriptor
    const scaled = components.some(
      ({ conversion: { scale, offset } = { scale: 1, offset: 0 } }) => scale !== 1 || offset !== 0,
    )
    if (scaled) {
      const described = await openImage(primary.source, choice).pixels()
      // The scaled float32 heights in Leveller need room for the full range of the input.
      const narrow = /^(?:u?int(?:8|16)|float16)$/u.test(sampleType)
      expect(described.sampleType).toBe(narrow ? 'float32' : 'float64')
      const expected = values.map((value, i) => {
        const { scale = 1, offset = 0 } = components[i % channels]?.conversion ?? {}
        const made = valid[i] ? value * scale + offset : Number.NaN
        return narrow ? Math.fround(made) : made
      })
      expect(Array.from(described.data, Number)).toEqual(expected)
    }
    const image = await openImage(primary.source, {
      ...choice,
      ...(scaled ? { stored: true } : {}),
    })
    const pixels = await image.pixels()
    expect(pixels).toMatchObject({ width, height })
    expect(pixels.components).toHaveLength(channels)
    expect(Array.from(pixels.data, Number)).toEqual(values)

    // Colors are measured in gray. Other images with several values need a choice.
    const kinds = direct.dataset.descriptor.components.map(({ kind }) => kind).join()
    const color = /^red,green,blue(?:,alpha)?$/u.test(kinds)
    const names = pixels.components.map(({ id }) => id).join()
    expect(color).toBe(/^red,green,blue(?:,alpha)?$/u.test(names))
    const single = channels === 1 || (channels === 2 && kinds.endsWith(',alpha'))
    if (!color && !single)
      await expect(image.statistics().table()).rejects.toThrow('Set "component" to one of: 0 (')
    const component = color || single ? 0 : channels - 1
    const channel = color || single ? {} : { component }
    const samples = Array.from({ length: width * height }, (_, i) => {
      const at = i * channels
      const [first, green, blue] = [0, 1, 2].map((c) => values[at + component + c] ?? Number.NaN)
      if (!color) return valid[at + component] ? (first ?? Number.NaN) : Number.NaN
      const known = valid[at] || valid[at + 1] || valid[at + 2]
      const gray = (2126 * (first ?? 0) + 7152 * (green ?? 0) + 722 * (blue ?? 0)) / 10000
      if (!known) return Number.NaN
      return direct.dataset.descriptor.sampleType.startsWith('float') ? gray : Math.round(gray)
    })
    const usable = samples.filter((value) => !Number.isNaN(value))
    const minimum = usable.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY)
    const maximum = usable.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY)
    const mean = usable.reduce((a, b) => a + b, 0) / usable.length
    const squares = usable.reduce((a, b) => a + (b - mean) ** 2, 0) / usable.length
    const row = (await image.statistics(channel).table()).row(0)
    expect(row).toMatchObject({
      count: width * height,
      finiteCount: usable.length,
      invalidCount: width * height - usable.length,
      min: minimum,
      max: maximum,
    })
    const near = Math.max(1e-12, Math.abs(maximum), Math.abs(minimum)) * 1e-9
    expect(Math.abs((row.mean ?? Number.NaN) - mean)).toBeLessThan(near)
    expect(
      Math.abs((row.populationStandardDeviation ?? Number.NaN) - Math.sqrt(squares)),
    ).toBeLessThan(near)

    const middle = minimum / 2 + maximum / 2
    const mask = samples.map((value) => value > middle)
    const chain = image.threshold({ above: middle, ...channel }).objects()
    const table = await chain.table()
    const found = table.rows().map((o) => [o.x, o.y, o.width, o.height, o.area].join())
    expect(found.sort()).toEqual(groups(mask, width, height))

    const program: Program = JSON.parse(JSON.stringify(chain))
    const { reader: _, ...named } = files
    const again = await (await run(primary.source, program, named)).table()
    expect(JSON.stringify(again)).toBe(JSON.stringify(table))
  } finally {
    await direct.close()
  }
})

// Reuse the codecs loaded for the format checks.
describe('measurements and pictures', fileFacts)
