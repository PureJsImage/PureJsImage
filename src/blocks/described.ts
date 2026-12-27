import { arrays, is64Bit } from '../engine/tile.ts'
import type { SampleType, Tile } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { ScientificConversion, ScientificValidRange } from '../scientific/dataset.ts'
import { type SampleNoData, usableSample } from '../scientific/scalar-no-data.ts'
import { unpackInteger } from './shared/packed.ts'
import { short } from './shared/words.ts'
import type { Component } from './step.ts'

const same = (a: ScientificConversion | undefined, b: ScientificConversion | undefined) =>
  a?.scale === b?.scale && a?.offset === b?.offset && a?.unit === b?.unit

/** `Values = 0.0615 x number + 89.62, in K.` */
function sentence(what: string, { scale, offset, unit }: ScientificConversion) {
  const scaled = scale === 1 ? 'number' : `${short(scale)} x number`
  const moved = offset ? ` ${offset < 0 ? '-' : '+'} ${short(Math.abs(offset))}` : ''
  return `${what} = ${scaled}${moved}${unit ? `, in ${unit}` : ''}.`
}

const listed = 4

interface Meaning {
  readonly components: readonly Component[]
  readonly scaled: boolean
  /** The numbers were asked for. */
  readonly numbers: boolean
  readonly valid?: ScientificValidRange | undefined
  /** Numbers that are missing, with their limits. */
  readonly invalid?: readonly [low: number, high: number] | undefined
  /** The file has a table for its values, which the reader does not apply. */
  readonly tables?: boolean
  /** What a number became that is missing because of a range. */
  readonly cover?: number | bigint
}

/** How the file turns numbers into values, for the report. */
export function meaningOf(meaning: Meaning) {
  const { components, scaled, numbers, valid, invalid, tables, cover } = meaning
  const became = cover === undefined ? '' : ` and are ${cover} here`
  return [
    ...(scaled ? rules(components, numbers) : []),
    ...(valid
      ? [`Numbers in the file outside ${valid[0]} to ${valid[1]} count as missing${became}.`]
      : []),
    ...(invalid
      ? [`Numbers in the file from ${invalid[0]} to ${invalid[1]} count as missing${became}.`]
      : []),
    ...(tables
      ? ['The file also has a table for the values of its numbers. It is not applied.']
      : []),
  ].join(' ')
}

function rules(components: readonly Component[], numbers: boolean) {
  const start = numbers
    ? 'These are the numbers in the file, because "stored" is set.'
    : 'The file stores numbers.'
  const [first] = components
  const { conversion = { scale: 1, offset: 0, ...(first?.unit ? { unit: first.unit } : {}) } } =
    first ?? {}
  if (components.every((item) => same(item.conversion, first?.conversion)))
    return [start, sentence('Values', conversion)]
  const known = components.flatMap(({ id, conversion }) =>
    conversion ? [sentence(`Values of ${id}`, conversion)] : [],
  )
  const more = known.length - listed
  return [
    start,
    ...known.slice(0, listed),
    ...(more > 0 ? [`${more} more components have a rule of their own.`] : []),
  ]
}

/** The values that stored numbers stand for. A missing sample becomes NaN first. */
function describe(
  { data: numbers, ...place }: Tile,
  data: Float64Array,
  components: readonly Component[],
  missing: readonly SampleNoData[],
  precision: { rounded: boolean },
): Tile {
  const { length } = numbers
  const step = components.length
  for (const [channel, { conversion }] of components.entries()) {
    const { scale = 1, offset = 0 } = conversion ?? {}
    const rule = missing[channel]
    if (!rule) continue
    if (is64Bit(numbers)) {
      const unpack = unpackInteger(scale, offset, precision)
      for (let i = channel; i < length; i += step) {
        const sample = numbers[i] ?? 0n
        if (!usableSample(sample, rule)) {
          data[i] = NaN
          continue
        }
        const value = unpack(sample)
        const n = Number(value)
        if (!Number.isFinite(n))
          throw invalidInput(
            'The unpacked value exceeds float64. Set stored to true to read the integers.',
          )
        if (
          typeof value === 'bigint' &&
          !Number.isSafeInteger(n) &&
          (BigInt(n) !== value || String(n) !== String(value))
        )
          precision.rounded = true
        data[i] = n
      }
      continue
    }
    for (let i = channel; i < length; i += step) {
      const number = numbers[i] ?? 0
      data[i] = usableSample(number, rule) ? Number(number) * scale + offset : Number.NaN
    }
  }
  return { ...place, data }
}

/** Largest stored number of the types whose values can fit in float32. */
const largest: Partial<Record<SampleType, number>> = {
  uint8: 255,
  int8: 128,
  uint16: 65535,
  int16: 32768,
}

/** Two neighbouring numbers must stay two values. float32 holds 24 bits. */
function fitsFloat32(stored: SampleType, { scale, offset }: ScientificConversion) {
  // Scaling a float32 can lose its smallest subnormal or its largest finite value.
  if (stored === 'float32') return offset === 0 && Math.abs(scale) === 1
  const top = largest[stored]
  if (top === undefined || Math.abs(scale) < 2 ** -149 || Math.abs(offset / scale) + top > 2 ** 23)
    return false
  if (Math.abs(offset) + top * Math.abs(scale) > (2 - 2 ** -23) * 2 ** 127) return false
  // Check cancellation at the stored integer closest to zero after conversion.
  const nearest = Math.round(-offset / scale)
  const small = nearest * scale + offset
  return small === 0 || Math.abs(small) >= 2 ** -149
}

/** An image of values instead of the numbers that a file stores. */
export function valuesOf(
  stored: SampleType,
  components: readonly Component[],
  missing: readonly SampleNoData[],
  /** `every` has the rules of all planes, which get the same type. */
  { ranged, every }: { readonly ranged: boolean; readonly every: readonly ScientificConversion[] },
) {
  const precision = { rounded: false }
  return {
    precisionNote: () =>
      precision.rounded
        ? 'Unpacking calculates in float64. Some values lost digits. Set stored to true for the original integers.'
        : undefined,
    type: 'float64',
    components: components.map(({ conversion, unit = conversion?.unit, ...item }) => ({
      ...item,
      ...(unit ? { unit } : {}),
      missing: [],
    })),
    image: {
      ...(every.every((item) => fitsFloat32(stored, item)) ? { compact: 'packed' as const } : {}),
      ...(ranged || components.some(({ missing }) => missing.length)
        ? { missing: [Number.NaN] }
        : {}),
      // The numbers and their values are in memory together.
      scratch: components.length * arrays[stored].BYTES_PER_ELEMENT,
    },
    cover: undefined,
    convert: (tile: Tile) =>
      describe(tile, new Float64Array(tile.data.length), components, missing, precision),
  } as const
}

/**
 * A number for the samples outside a range, because blocks and files know only single values. It is
 * the marker of the file, or else a number of this type that the rule already excludes.
 */
function coverOf(type: SampleType, { missing: [marker] }: Component, rule: SampleNoData) {
  if (marker !== undefined) return marker
  if (type.startsWith('float')) return Number.NaN
  const bits = 8 * arrays[type].BYTES_PER_ELEMENT
  const [low, high] = type.startsWith('u')
    ? [0n, 2n ** BigInt(bits) - 1n]
    : [-(2n ** BigInt(bits - 1)), 2n ** BigInt(bits - 1) - 1n]
  const limits = Object.values(rule)
    .flat()
    .flatMap((limit) =>
      typeof limit === 'number' && Number.isSafeInteger(limit) ? [BigInt(limit)] : [],
    )
  const found = [low, high, ...limits].find(
    (value) =>
      value >= low && value <= high && !usableSample(bits === 64 ? value : Number(value), rule),
  )
  return found === undefined || bits === 64 ? found : Number(found)
}

/** The stored numbers, with one marker for every sample outside the range of the file. */
export function numbersOf(
  type: SampleType,
  components: readonly Component[],
  missing: readonly SampleNoData[],
) {
  const covers = components.map((component, i) => {
    const rule = missing[i]
    return rule && coverOf(type, component, rule)
  })
  const blank = covers.some((cover) => Number.isNaN(cover))
  return {
    type,
    components: components.map((component, i) => {
      const cover = covers[i]
      return cover === undefined || Number.isNaN(cover) || component.missing.includes(cover)
        ? component
        : { ...component, missing: [cover] }
    }),
    image: blank ? { missing: [Number.NaN] } : {},
    cover: covers[0],
    convert(tile: Tile): Tile {
      const { data } = tile
      const step = components.length
      for (const [channel, cover] of covers.entries()) {
        const rule = missing[channel]
        const known = components[channel]?.missing ?? []
        if (cover === undefined || !rule) continue
        const outside = (value: number | bigint) =>
          !usableSample(value, rule) && !known.includes(value) && !Number.isNaN(value)
        if (is64Bit(data)) {
          for (let i = channel; i < data.length; i += step)
            if (outside(data[i] ?? 0n)) data[i] = BigInt(cover)
        } else {
          for (let i = channel; i < data.length; i += step)
            if (outside(data[i] ?? 0)) data[i] = Number(cover)
        }
      }
      return tile
    },
  } as const
}
