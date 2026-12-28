import { throwIfAborted } from '../../abort.ts'
import { checkFileEnd, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, type ImageSourceReadOptions, readExactly } from '../../source.ts'
import type { ScientificDataset, ScientificMetadataObject } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { instrument, sampleCount } from './instrument-array.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

const described = instrument('grib1', 'GRIB edition 1', ['grb', 'grib', 'grb1', 'grib1'], '1.1.0')
export const grib1ReaderDescriptor = Object.freeze({
  ...described,
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple' }),
})

function signedMagnitude(n: number, sign: number) {
  return n >= sign ? sign - n : n
}
function ibmFloat(word: number) {
  const mantissa = word & 0xffffff
  return (word >>> 31 ? -1 : 1) * mantissa * 16 ** (((word >>> 24) & 127) - 70)
}
const u24 = (view: DataView, offset: number) =>
  view.getUint16(offset) * 256 + view.getUint8(offset + 2)
const header = (bytes: Uint8Array) =>
  bytes.length >= 8 && viewOf(bytes).getUint32(0) === 0x47524942 && bytes[7] === 1

/** The common parameters of the international table. A center has its own list from 128 on. */
const parameters = new Map<number, readonly [name: string, unit: string]>([
  [1, ['Pressure', 'Pa']],
  [2, ['Pressure reduced to mean sea level', 'Pa']],
  [7, ['Geopotential height', 'gpm']],
  [11, ['Temperature', 'K']],
  [15, ['Maximum temperature', 'K']],
  [16, ['Minimum temperature', 'K']],
  [17, ['Dew point temperature', 'K']],
  [32, ['Wind speed', 'm/s']],
  [33, ['Wind from the west', 'm/s']],
  [34, ['Wind from the south', 'm/s']],
  [51, ['Specific humidity', 'kg/kg']],
  [52, ['Relative humidity', '%']],
  [61, ['Total precipitation', 'kg/m²']],
  [71, ['Total cloud cover', '%']],
])

/** What the product section says about a message. */
function productOf(product: DataView) {
  const at = (offset: number) => product.getUint8(offset)
  const table = at(3)
  const parameter = at(8)
  const time = [at(13), at(14), at(15), at(16)] as const
  const [month, day, hour, minute] = time
  const date = new Date(Date.UTC((at(24) - 1) * 100 + at(12), month - 1, day, hour, minute))
  const known = table >= 1 && table <= 3 ? parameters.get(parameter) : undefined
  const pressure = at(9) === 100 ? product.getUint16(10) : undefined
  const name = known?.[0] ?? `GRIB1 parameter ${parameter} of table ${table}, center ${at(4)}`
  return {
    name: pressure === undefined ? name : `${name}, ${pressure} hPa`,
    unit: known?.[1],
    metadata: {
      center: at(4),
      parameterTableVersion: table,
      parameter,
      levelType: at(9),
      level: product.getUint16(10),
      ...(at(24) > 0 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
        ? { referenceTime: date.toISOString() }
        : {}),
      timeUnit: at(17),
      timePeriods: [at(18), at(19)],
      timeRange: at(20),
    },
  }
}

const open = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  const view = async (offset: number, length: number, options: ImageSourceReadOptions = context) =>
    // The next read can reuse these bytes.
    viewOf(Uint8Array.from(await readExactly(source, offset, length, options)))
  const entries: { id: string; name: string; dataset: ScientificDataset }[] = []
  /** The values that were read last. Two planes of one message need them unpacked only once. */
  let unpacked: { message: number; data: Uint8Array } | undefined

  /** Reads the sections of a message, and gives the offset behind it. */
  const message = async (start: number): Promise<number> => {
    const number = entries.length
    if (number >= 1024) throw limitExceeded('GRIB1 exceeds 1024 messages')
    const length = u24(await view(start, 8), 4)
    const end = start + length - 4
    if (length < 12) throw invalidInput('Invalid GRIB1 message extent')
    checkFileEnd(end + 4, source.size)
    if ((await view(end, 4)).getUint32(0) !== 0x37373737)
      throw invalidInput('Invalid GRIB1 message extent')
    let cursor = start + 8
    const section = async (min: number) => {
      const offset = cursor
      if (end - offset < 3) throw invalidInput('GRIB1 section is outside its message')
      const size = u24(await view(offset, 3), 0)
      if (size < min) throw invalidInput('Short GRIB1 section')
      if (size > end - offset) throw invalidInput('GRIB1 section is outside its message')
      cursor += size
      return { offset, size, head: await view(offset, min) }
    }
    const { head: product } = await section(28)
    const flags = product.getUint8(7)
    if (!(flags & 128)) throw unsupportedOperation('GRIB1 requires an explicit grid')
    const decimal = signedMagnitude(product.getUint16(26), 32768)
    const { head: grid } = await section(28)
    const w = grid.getUint16(6),
      h = grid.getUint16(8)
    const scan = grid.getUint8(27)
    if (
      grid.getUint8(5) !== 0 ||
      w === 65535 ||
      h === 65535 ||
      scan & 63 ||
      !(grid.getUint8(16) & 128)
    )
      throw unsupportedOperation('Expected GRIB1 regular latitude/longitude rows')
    const count = sampleCount(w, h)
    const bitmap = flags & 64 ? await section(6) : undefined
    let stored = count
    if (bitmap) {
      const { head, offset, size } = bitmap
      const spare = head.getUint8(3)
      if (head.getUint16(4) !== 0 || spare > 15 || (size - 6) * 8 - spare !== count)
        throw unsupportedOperation('Expected GRIB1 explicit grid bitmap')
      const mask = new Uint8Array((await view(offset + 6, size - 6)).buffer)
      stored = 0
      for (let i = 0; i < count; i++) if ((mask[i >>> 3] ?? 0) & (128 >>> (i & 7))) stored++
    }
    const packed = await section(11)
    const unused = packed.head.getUint8(3),
      bits = packed.head.getUint8(10)
    if (cursor !== end || unused > 15 || bits > 32)
      throw unsupportedOperation('Expected GRIB1 simple grid-point packing')
    const binary = signedMagnitude(packed.head.getUint16(4), 32768)
    const base = ibmFloat(packed.head.getUint32(6)),
      factor = 2 ** binary,
      divisor = 10 ** decimal
    if (
      !factor ||
      !divisor ||
      !Number.isFinite(divisor) ||
      !Number.isFinite((Math.abs(base) + (2 ** bits - 1) * factor) / divisor)
    )
      throw invalidInput('Invalid GRIB1 scaling')
    const limit = (packed.size - 11) * 8 - unused
    if (stored * bits > limit) throw invalidInput('Short GRIB1 packed values')
    if (stored * bits !== limit) throw invalidInput('Unexpected GRIB1 packed value count')

    const unpack = async (options: ImageSourceReadOptions): Promise<Uint8Array> => {
      if (unpacked?.message === number) return unpacked.data
      const mask = bitmap && (await view(bitmap.offset + 6, bitmap.size - 6, options))
      const values = await view(packed.offset + 11, packed.size - 11, options)
      const data = new Uint8Array(count * 8)
      const output = viewOf(data)
      let offset = 0
      for (let i = 0; i < count; i++) {
        let value = Number.NaN
        if (!mask || mask.getUint8(i >>> 3) & (128 >>> (i & 7))) {
          value = 0
          for (let j = 0; j < bits; j++, offset++)
            value = value * 2 + ((values.getUint8(offset >>> 3) >>> (7 - (offset & 7))) & 1)
          value = (base + value * factor) / divisor
        }
        output.setFloat64(i * 8, value, true)
      }
      throwIfAborted(options.signal)
      unpacked = { message: number, data }
      return data
    }
    const values: ImageSource = {
      size: count * 8,
      read: async (offset, length, options = {}) =>
        (await unpack(options)).subarray(offset, offset + length),
    }
    const axis = (
      id: 'longitude' | 'latitude',
      n: number,
      start: number,
      step: number,
      sign: number,
    ) => ({
      ...indexAxis(id, n, 'space'),
      direction: id === 'latitude' ? ('north' as const) : ('east' as const),
      unit: 'degree',
      coordinates: {
        type: 'linear' as const,
        origin: signedMagnitude(u24(grid, start), 8388608) / 1000,
        step: (sign * grid.getUint16(step)) / 1000,
      },
    })
    const { name, unit, metadata } = productOf(product)
    const grib1: ScientificMetadataObject = { message: number, ...metadata }
    const dataset = createContiguousArrayDataset({
      source: values,
      dataOffset: 0,
      sourceSampleType: 'float64',
      sourceLittleEndian: true,
      axes: [
        axis('longitude', w, 13, 23, scan & 128 ? -1 : 1),
        axis('latitude', h, 10, 25, scan & 64 ? 1 : -1),
      ],
      components: [{ id: 'value', name, kind: 'scalar', ...(unit ? { unit } : {}) }],
      planePairs: [
        ['longitude', 'latitude'],
        ['latitude', 'longitude'],
      ],
      ...(bitmap ? { noDataValue: Number.NaN } : {}),
      metadata: { grib1 },
      limits: microscopyLimits,
    })
    entries.push({ id: `field/${number}`, name, dataset })
    return end + 4
  }

  let cursor = 0
  while (cursor < source.size) {
    throwIfAborted(context.signal)
    cursor = await message(cursor)
    // Archives put zeros or the header of a bulletin between two messages.
    let next = -1
    while (next < 0 && cursor < source.size) {
      const bytes = await readExactly(
        source,
        cursor,
        Math.min(65536, source.size - cursor),
        context,
      )
      for (let i = 0; next < 0 && i + 8 <= bytes.length; i++)
        if (bytes[i] === 0x47 && viewOf(bytes).getUint32(i) === 0x47524942) next = i
      if (next >= 0) {
        if (bytes[next + 7] !== 1)
          throw unsupportedOperation('A GRIB1 file with messages of another edition is unsupported')
        cursor += next
      } else cursor = bytes.length < 65536 ? source.size : cursor + bytes.length - 7
    }
  }
  return arrayDocument(context, grib1ReaderDescriptor, entries, { messages: entries.length })
}

export const grib1Reader: ScientificReader = Object.freeze({
  descriptor: grib1ReaderDescriptor,
  guide: { names: true },
  matchesHeader: header,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const prefix = await readExactly(source, 0, Math.min(source.size, 8), context)
    return { confidence: header(prefix) ? 0.98 : 0 }
  },
  open,
})
