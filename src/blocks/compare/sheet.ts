import { pngCodec } from '../../codec-entries/png.ts'
import { part as cut } from '../../engine/tile.ts'
import type { Area, EngineValue } from '../../engine/types.ts'
import type { PreviewPlatform } from '../../inspect/preview.ts'
import { inverse } from '../../locate/fit.ts'
import { arrange, lengthOf, needed } from '../../sheet/arrange.ts'
import { drawSheet } from '../../sheet/draw.ts'
import { sheetPng } from '../../sheet/png.ts'
import type { Arrangement, Patch, Place } from '../../sheet/types.ts'
import type { LookPicture } from '../results/look.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import {
  type Context,
  derived,
  given,
  ownValue,
  type Step,
  sourceArea,
  wholeArea,
} from '../step.ts'
import { Alignment, mapped } from './align.ts'
import { Changes } from './changes.ts'

/** What a comparison knows before the pictures are read again. */
export interface Compared {
  /** This image. */
  readonly after: Step
  /** The image "with", as it was opened, or on the pixels of this one without `fit`. */
  readonly before: Step
  readonly changes: EngineValue<Changes>
  readonly fit: EngineValue<Alignment> | undefined
}

/** The rows, and the parts of both pictures that they need. */
class Planned {
  readonly arrangement: Arrangement
  constructor(arrangement: Arrangement) {
    this.arrangement = arrangement
  }
}

class Patches {
  readonly list: readonly (Patch | undefined)[]
  constructor(list: readonly (Patch | undefined)[]) {
    this.list = list
  }
}

const position = ({ x, y }: Area) => `${x},${y}`
const legend = [
  'First picture ("with"), second picture, difference.',
  'Red: brighter or another color. Blue: darker.',
  'Text: number, x,y in the first, x,y in the second, size.',
]

function placesOf({ after, before }: Compared, changes: Changes, fit?: Alignment): Place[] {
  const found = fit?.found
  const flipped = after.southFirst
  const matrix = found ? inverse(found.matrix) : { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
  const place = (name: string, area: Area, more: Pick<Place, 'framed' | 'rejected'>): Place => {
    const box = found ? mapped(found, area, before.image) : area
    const { width, height } = sourceArea(after.layout, area)
    return {
      ...more,
      box: { ...box, width: Math.max(1, box.width), height: Math.max(1, box.height) },
      label: [
        name,
        position(sourceArea((found ? before : after).layout, box)),
        position(sourceArea(after.layout, area)),
        `${width}x${height}`,
      ].join('  '),
      matrix,
      finest: Math.max(1, lengthOf(matrix, box)),
      ...(flipped ? { flipped } : {}),
    }
  }
  const { rectangles, noise } = changes
  if (rectangles.length)
    return rectangles.map(({ left: x, top: y, right, bottom }, i) =>
      place(String(i + 1), { x, y, width: right - x, height: bottom - y }, { framed: true }),
    )
  const all = wholeArea(after.image)
  return [
    place('ALL', all, { framed: false }),
    ...(noise?.near ?? []).map(({ x, y, width, height }, i) => {
      const area = {
        ...{ x, y },
        width: Math.min(all.width - x, width),
        height: Math.min(all.height - y, height),
      }
      return place(String.fromCharCode(65 + i), area, { framed: true, rejected: true })
    }),
  ]
}

function headerOf({ rectangles, more }: Changes, rows: number) {
  if (rectangles.length)
    return [...legend, ...(more ? ['There are more places. These are the largest.'] : [])]
  return [
    ...legend,
    rows > 1 ? 'No change is listed. Yellow: rejected as noise.' : 'No change is listed.',
  ]
}

/** Copy the parts of one picture that the rows need, in one pass. */
function patchesOf(
  context: Context,
  key: string,
  step: Step,
  plan: EngineValue<Planned>,
  picture: 0 | 1,
): EngineValue<Patches> {
  const { image } = step
  const channels = shownChannels(step)
  return ownValue(context, {
    key: `${key}:sheet ${picture}`,
    name: 'parts for a sheet',
    needs: [plan, rangeOf(context, step)],
    image,
    block: 256,
    bytes: 0,
    begin([made, range], grow) {
      const levels = given(range, Float64Array)
      const paint = painter(step)
      const parts = given(made, Planned).arrangement.rows.map((row) => {
        const found = needed(row, picture, image)
        if (!found) return undefined
        const { area, step } = found
        const [width, height] = [Math.ceil(area.width / step), Math.ceil(area.height / step)]
        return { ...found, width, height, sums: new Float32Array(width * height * 3) }
      })
      const all = parts.reduce((sum, part) => sum + (part?.sums.length ?? 0), 0)
      grow(4 * all)
      return {
        add(tile) {
          for (const found of parts) {
            if (!found) continue
            const { area, step, width: wide, sums } = found
            const x = Math.max(tile.x, area.x)
            const y = Math.max(tile.y, area.y)
            const width = Math.min(tile.x + tile.width, area.x + area.width) - x
            const height = Math.min(tile.y + tile.height, area.y + area.height) - y
            if (width <= 0 || height <= 0) continue
            const bytes = paint(cut(tile, { x, y, width, height }), levels)
            for (let row = 0, from = 0; row < height; row++) {
              const line = Math.floor((y + row - area.y) / step) * wide
              for (let column = 0; column < width; column++, from += channels) {
                const to = 3 * (line + Math.floor((x + column - area.x) / step))
                // Transparent pixels show white, as in a JPEG.
                const alpha = channels === 4 ? Number(bytes[from + 3]) / 255 : 1
                for (let c = 0; c < 3; c++)
                  sums[to + c] =
                    Number(sums[to + c]) +
                    Number(bytes[from + (channels === 1 ? 0 : c)]) * alpha +
                    255 * (1 - alpha)
              }
            }
          }
        },
        finish() {
          grow(all)
          return new Patches(
            parts.map((part): Patch | undefined => {
              if (!part) return undefined
              const { area, step, width, height, sums } = part
              const data = new Uint8Array(sums.length)
              for (let v = 0, i = 0; v < height; v++) {
                const tall = Math.min(step, area.height - v * step)
                for (let u = 0; u < width; u++) {
                  const count = tall * Math.min(step, area.width - u * step)
                  for (let c = 0; c < 3; c++, i++) data[i] = Math.round(Number(sums[i]) / count)
                }
              }
              return { data, width, height, x: area.x, y: area.y, stepX: step, stepY: step }
            }),
          )
        },
      }
    },
  })
}

/** One picture with a row for each place: before, after and the difference. */
export function sheetOf(
  context: Context,
  key: string,
  compared: Compared,
  platform: PreviewPlatform,
): EngineValue<LookPicture> {
  const { after, before, changes, fit } = compared
  const plan = derived(
    context,
    `${key}:sheet rows`,
    [changes, ...(fit ? [fit] : [])],
    ([made, aligned]) => {
      const found = given(made, Changes)
      const places = placesOf(compared, found, fit ? given(aligned, Alignment) : undefined)
      return new Planned(arrange(places, headerOf(found, places.length), () => before.image))
    },
  )
  const both = [
    patchesOf(context, key, before, plan, 0),
    patchesOf(context, key, after, plan, 1),
  ] as const
  return ownValue(context, {
    key: `${key}:sheet`,
    name: 'sheet',
    needs: [plan, ...both],
    block: 0,
    bytes: 0,
    begin: ([made, one, two], grow) => ({
      async finish() {
        const { arrangement } = given(made, Planned)
        const { width, height, rows, panel, stepX, stepY } = arrangement
        // The picture, its file, and six numbers for each pixel of the largest row.
        grow(6 * width * height + 60 * panel.width * panel.height)
        const lists = [given(one, Patches).list, given(two, Patches).list] as const
        const canvas = drawSheet(arrangement, (row, picture) => lists[picture][row])
        const bytes = await sheetPng(canvas, pngCodec, platform)
        return {
          ...{ bytes, mimeType: 'image/png', width, height },
          panels: rows.map(({ label, x, y }) => ({
            step: context.step,
            block: context.block,
            caption: label,
            area: { x, y, width: 2 * stepX + panel.width, height: 18 + 2 * stepY + panel.height },
          })),
        }
      },
    }),
  })
}
