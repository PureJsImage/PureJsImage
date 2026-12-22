import { arrays } from '../engine/tile.ts'
import type { SampleType, Tile } from '../engine/types.ts'
import type { ScientificConversion } from '../scientific/dataset.ts'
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

/** How the file turns numbers into values, for the report. */
export function meaningOf(components: readonly Component[], numbers: boolean) {
  const start = numbers
    ? 'These are the numbers in the file, because "stored" is set.'
    : 'The file stores numbers.'
  const [first] = components
  if (first?.conversion && components.every((item) => same(item.conversion, first.conversion)))
    return `${start} ${sentence('Values', first.conversion)}`
  const known = components.flatMap(({ id, conversion }) =>
    conversion ? [sentence(`Values of ${id}`, conversion)] : [],
  )
  const more = known.length - listed
  return [
    start,
    ...known.slice(0, listed),
    ...(more > 0 ? [`${more} more components have a rule of their own.`] : []),
  ].join(' ')
}

/** The values that stored numbers stand for. A marker of a missing sample becomes NaN first. */
function describe(
  { data: numbers, ...place }: Tile,
  data: Float32Array | Float64Array,
  components: readonly Component[],
): Tile {
  const { length } = numbers
  const step = components.length
  for (const [channel, { conversion, missing }] of components.entries()) {
    const { scale = 1, offset = 0 } = conversion ?? {}
    for (let i = channel; i < length; i += step) {
      const number = numbers[i] ?? 0
      let marked = false
      for (let m = 0; m < missing.length; m++) if (number === missing[m]) marked = true
      data[i] = marked ? Number.NaN : Number(number) * scale + offset
    }
  }
  return { ...place, data }
}

/** An image of values instead of the numbers that a file stores. */
export function valuesOf(stored: SampleType, components: readonly Component[]) {
  // 16 bits and float32 fit in float32. Larger numbers need float64.
  const type = /^(?:u?int(?:8|16)|float32)$/u.test(stored) ? 'float32' : 'float64'
  return {
    type,
    components: components.map(({ conversion, unit = conversion?.unit, ...item }) => ({
      ...item,
      ...(unit ? { unit } : {}),
      missing: [],
    })),
    image: {
      ...(components.some(({ missing }) => missing.length) ? { missing: [Number.NaN] } : {}),
      // The numbers and their values are in memory together.
      scratch: components.length * arrays[stored].BYTES_PER_ELEMENT,
    },
    convert: (tile: Tile) => describe(tile, new arrays[type](tile.data.length), components),
  } as const
}
