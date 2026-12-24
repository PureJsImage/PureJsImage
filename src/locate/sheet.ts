import type { FormatPlatform } from '../inspect/formats.ts'
import { type Pair, pairSheet, type SheetPicture } from '../sheet/pairs.ts'
import type { Source } from '../sheet/read.ts'
import { ambiguous, type Location, type Picture, type Result } from './match.ts'

const sizeOf = ({ width, height, originalWidth, originalHeight }: Picture) => ({
  width: originalWidth ?? width,
  height: originalHeight ?? height,
})

const labelOf = ({ corners: [corner], turn, scale, mirrored, same }: Location) =>
  [
    `at ${Math.round(corner?.x ?? 0)},${Math.round(corner?.y ?? 0)}`,
    ...(mirrored ? ['mirrored'] : []),
    `turn ${turn}`,
    `scale ${Number(scale.toPrecision(3))}`,
    `same ${Math.round(100 * same)}%`,
  ].join('  ')

/** The part, its place in the whole, and the difference. `tried` are places that were rejected, or some of several places that fit. */
export async function locateSheet(
  part: Source,
  whole: Source,
  [p, w]: readonly [Picture, Picture],
  found: Result,
  tried: readonly Location[],
  platform: FormatPlatform,
): Promise<SheetPicture> {
  const other = { source: whole, size: sizeOf(w) }
  const both: Pair = { label: 'The whole pictures', matrix: undefined, ...other }
  const pair = (place: Location, name: string): Pair => ({
    label: `${name}${labelOf(place)}`,
    matrix: place.matrix,
    ...other,
  })
  const several = found.reason === ambiguous.reason
  const pairs =
    found.answer === 'yes'
      ? [pair(found, '')]
      : [
          both,
          ...tried.map((place, i) => ({
            ...pair(place, `${String.fromCharCode(65 + i)}  `),
            rejected: true,
          })),
        ]
  return pairSheet(
    part,
    sizeOf(p),
    pairs,
    [
      ...(found.answer === 'yes' || tried.length
        ? [
            'The part, the same place in the whole, difference.',
            'Red: brighter or another color. Blue: darker.',
          ]
        : ['The part and the whole.']),
      `Answer: ${found.answer}${found.answer === 'yes' ? `, ${found.kind}` : ''}.${!tried.length ? '' : several ? ' Yellow: this place fits, but it is not the only one.' : ' Yellow: this place was rejected.'}`,
    ],
    platform,
  )
}
