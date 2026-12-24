import type { Area, EngineImage, Scan, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { Location } from '../../locate/match.ts'
import type { Layout, Step } from '../step.ts'
import { sourceArea } from '../step.ts'
import { Table, type TableColumn } from '../table.ts'
import { type Alignment, lessDetail, mapped } from './align.ts'
import { Evidence, type Noise } from './noise.ts'
import { Small, smallBytes } from './small.ts'

/** Changed pixels that lie close together, and the smallest rectangle around them. */
interface Change {
  left: number
  top: number
  right: number
  bottom: number
  different: number
  delta: number
  /** Sum of the mean difference of each pixel. */
  sum: number
  largest: number
}
/** Pixels that at least one image has, and pixels whose difference is a number. */
interface Present {
  pixels: number
  measured: number
}

/** What the differences of all pixels add up to. */
export class Changes {
  readonly whole: Readonly<Change & Present>
  readonly similarity: number
  readonly noise: Noise | undefined
  /** The largest changed rectangles. They do not overlap. */
  readonly rectangles: readonly Readonly<Change & Present>[]
  /** Changed places that are not in the list. */
  readonly more: number
  constructor(values: Changes) {
    this.noise = values.noise
    this.whole = values.whole
    this.similarity = values.similarity
    this.rectangles = values.rectangles
    this.more = values.more
  }
}

/** Rows with places. A page can have many small changes. */
const shown = 20
/** Blur marks more wrong places when the other picture has less detail. */
const shownSmaller = 5
/** Changed pixels in one cell or in two that touch belong together. */
const smallest = 8
const mostCells = 2 ** 18

const cellsOf = ({ width, height }: Pick<Area, 'width' | 'height'>) => {
  let size = smallest
  while (Math.ceil(width / size) * Math.ceil(height / size) > mostCells) size *= 2
  return { size, across: Math.ceil(width / size), down: Math.ceil(height / size) }
}

const bitsOf = ({ width, height }: Pick<Area, 'width' | 'height'>) =>
  Math.ceil((width * height) / 8)

/** Memory for the cells of an image. */
export function changeBytes(image: EngineImage) {
  const { across, down } = cellsOf(image)
  return (
    across * down * (5 * 4 + 3 * 8) +
    (image.channels > 4 ? Evidence.bytes(across * down) + smallBytes(image) : 0)
  )
}

/** Count the differences of all pixels in one pass. */
export function countChanges(
  image: EngineImage,
  grow: (bytes: number) => void,
  alignment: Alignment | undefined,
  tolerance: number,
): Scan<Changes> {
  const { size, across, down } = cellsOf(image)
  const cells = across * down
  const evidence = image.channels > 4 ? new Evidence(size, across, cells) : undefined
  const small = evidence && new Small(image)
  const count = new Uint32Array(cells)
  const left = new Uint32Array(cells).fill(0xffffffff)
  const top = new Uint32Array(cells).fill(0xffffffff)
  const right = new Uint32Array(cells)
  const bottom = new Uint32Array(cells)
  const deltas = new Float64Array(cells)
  let delta = 0
  const sums = new Float64Array(cells)
  const most = new Float64Array(cells)
  // One bit for each pixel that no image has, and for each pixel without a difference. A rectangle
  // is known at the end, and only its own pixels count. Most images need none of this.
  let absent: Uint8Array | undefined
  let unmeasured: Uint8Array | undefined
  let pixels = 0
  let measured = 0
  let different = 0
  let sum = 0
  let largest = 0
  let similar = 0
  let windows = 0
  return {
    add(tile: Tile) {
      const { data, x: tileX, y: tileY, width, height, stride, channels } = tile
      const g = channels === 10 ? 1 : 0
      // Sums of one tile first. The tiles of a pass always have the same size.
      let tileSum = 0
      let tileSimilar = 0
      for (let row = 0; row < height; row++) {
        const y = tileY + row
        const line = Math.floor(y / size) * across
        for (let column = 0, i = row * stride; column < width; column++, i += channels) {
          const likeness = Number(data[i + 2])
          if (Number.isFinite(likeness)) {
            tileSimilar += likeness
            windows++
          }
          const apart = Number(data[i])
          const mean = Number(data[i + 1])
          const x = tileX + column
          if (Number.isNaN(mean)) {
            if (!absent || !unmeasured) {
              grow(2 * bitsOf(image))
              absent = new Uint8Array(bitsOf(image))
              unmeasured = new Uint8Array(bitsOf(image))
            }
            const at = y * image.width + x
            unmeasured[at >> 3] = (unmeasured[at >> 3] ?? 0) | (1 << (at & 7))
            if (Number.isNaN(apart)) {
              absent[at >> 3] = (absent[at >> 3] ?? 0) | (1 << (at & 7))
              continue
            }
          } else measured++
          pixels++
          const cell = line + Math.floor(x / size)
          if (evidence) {
            evidence.add(
              cell,
              x,
              y,
              apart,
              Number(data[i + 4]),
              Number(data[i + 4 + g]),
              Number(data[i + 4 + 2 * g]),
              Number(data[i + 5 + 2 * g]),
              Number(data[i + 5 + 3 * g]),
              Number(data[i + 5 + 4 * g]),
            )
          }
          if (apart === 0) continue
          different++
          count[cell] = (count[cell] ?? 0) + 1
          left[cell] = Math.min(left[cell] ?? 0, x)
          top[cell] = Math.min(top[cell] ?? 0, y)
          right[cell] = Math.max(right[cell] ?? 0, x + 1)
          bottom[cell] = Math.max(bottom[cell] ?? 0, y + 1)
          if (!Number.isNaN(mean)) {
            tileSum += mean
            const color = Number(data[i + 3])
            if (Number.isFinite(color)) {
              delta += color
              deltas[cell] = Number(deltas[cell]) + color
            }
            sums[cell] = (sums[cell] ?? 0) + mean
          }
          // A sample that only one image has gives no number.
          if (apart === Number.POSITIVE_INFINITY) continue
          if (apart > largest) largest = apart
          if (apart > (most[cell] ?? 0)) most[cell] = apart
        }
      }
      small?.add(tile, 4)
      sum += tileSum
      similar += tileSimilar
    },
    finish: () => {
      const without = (bits: Uint8Array | undefined, change: Change) =>
        areaOf(change) - (bits ? marked(bits, image.width, change) : 0)
      if (!pixels)
        throw invalidInput(
          'No pixels to compare. Check the overlap, missing samples and ignore rectangles.',
        )
      const scale = alignment?.found.scale
      const noise = small && evidence.noise(count, scale, small, grow, alignment?.sparse ?? false)
      const { found, more } = largestOf(
        join(across, down, count, noise?.scans?.place, (cell) => ({
          left: left[cell] ?? 0,
          top: top[cell] ?? 0,
          right: right[cell] ?? 0,
          bottom: bottom[cell] ?? 0,
          different: count[cell] ?? 0,
          delta: Number(deltas[cell]),
          sum: sums[cell] ?? 0,
          largest: most[cell] ?? 0,
        })),
        noise && !noise.scans && (scale ?? 1) < lessDetail ? shownSmaller : shown,
      )
      return new Changes({
        noise,
        more,
        whole: {
          ...{ left: 0, top: 0, right: image.width, bottom: image.height },
          ...{ pixels, measured, different, sum, largest, delta },
        },
        // Small images have no window. Equal ones are still equal, but a tolerance hides differences.
        similarity: windows ? similar / windows : different || tolerance ? Number.NaN : 1,
        rectangles: found.map((change) => ({
          ...change,
          pixels: without(absent, change),
          measured: without(unmeasured, change),
        })),
      })
    },
  }
}

/** Bits that are set inside a rectangle. */
function marked(bits: Uint8Array, width: number, { left, top, right, bottom }: Change) {
  let sum = 0
  for (let y = top; y < bottom; y++)
    for (let at = y * width + left, end = y * width + right; at < end; at++)
      sum += ((bits[at >> 3] ?? 0) >> (at & 7)) & 1
  return sum
}

function include(change: Change, other: Readonly<Change>) {
  change.left = Math.min(change.left, other.left)
  change.top = Math.min(change.top, other.top)
  change.right = Math.max(change.right, other.right)
  change.bottom = Math.max(change.bottom, other.bottom)
  change.different += other.different
  change.delta += other.delta
  change.sum += other.sum
  change.largest = Math.max(change.largest, other.largest)
}

/** Join cells with changes that touch, also at a corner, and those with the same place. */
function join(
  across: number,
  down: number,
  count: Uint32Array,
  place: Uint32Array | undefined,
  read: (cell: number) => Change,
) {
  const known = new Map<number, Change>()
  const seen = new Uint8Array(count.length)
  const waiting = new Uint32Array(count.length)
  const changes: Change[] = []
  for (let from = 0; from < count.length; from++) {
    if (seen[from] || !count[from]) continue
    const change = read(from)
    seen[from] = 1
    waiting[0] = from
    for (let length = 1; length > 0; ) {
      const cell = waiting[--length] ?? 0
      const x = cell % across
      const y = Math.floor(cell / across)
      for (let v = Math.max(0, y - 1); v <= Math.min(down - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(across - 1, x + 1); u++) {
          const next = v * across + u
          if (seen[next] || !count[next]) continue
          seen[next] = 1
          include(change, read(next))
          waiting[length++] = next
        }
    }
    const number = place?.[from]
    const same = number && known.get(number)
    if (same) include(same, change)
    else changes.push(change)
    if (number && !same) known.set(number, change)
  }
  return changes
}

const areaOf = ({ left, top, right, bottom }: Change) => (right - left) * (bottom - top)
const overlap = (a: Change, b: Change) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The largest rectangles, after those that overlap one of them became part of it. */
function largestOf(changes: readonly Change[], shown: number) {
  let rest = [...changes]
  const found: Change[] = []
  while (rest.length && found.length < shown) {
    const next = rest.reduce((most, change) => (areaOf(change) > areaOf(most) ? change : most))
    rest = rest.filter((change) => change !== next)
    // A rectangle that grows can reach others.
    for (let before = -1; before !== rest.length + found.length; ) {
      before = rest.length + found.length
      for (const list of [found, rest]) {
        const near = list.filter((change) => overlap(change, next))
        for (const change of near) {
          include(next, change)
          list.splice(list.indexOf(change), 1)
        }
      }
    }
    found.push(next)
  }
  found.sort((a, b) => areaOf(b) - areaOf(a) || a.top - b.top || a.left - b.left)
  return { found, more: rest.length }
}

/** The whole image first, and then its largest changed rectangles. */
export function changeTable(
  changes: Changes,
  layout: Layout,
  unit: string | undefined,
  color: boolean,
  fit: Location | undefined,
  other: Step,
) {
  const share = (part: number, all: number) => (all ? part / all : Number.NaN)
  const row = (change: Changes['whole'], similarity: number) => {
    const { left: x, top: y, right, bottom, different, pixels, measured, sum, largest } = change
    const target = fit
      ? sourceArea(
          other.layout,
          mapped(fit, { x, y, width: right - x, height: bottom - y }, other.image),
        )
      : undefined
    return {
      withX: target?.x ?? 0,
      withY: target?.y ?? 0,
      withWidth: target?.width ?? 0,
      withHeight: target?.height ?? 0,
      turn: fit?.turn ?? 0,
      scale: fit?.scale ?? 1,
      mirrored: Number(fit?.mirrored ?? false),
      variant: Number(fit?.kind === 'variant'),
      same: fit?.same ?? 0,
      inside: fit?.inside ?? 0,
      shiftX: fit?.matrix.tx ?? 0,
      shiftY: fit?.matrix.ty ?? 0,
      noise: changes.noise?.level ?? 0,
      ciede2000: share(change.delta, measured),
      ...sourceArea(layout, { x, y, width: right - x, height: bottom - y }),
      different: share(different, pixels),
      mean: share(sum, measured),
      largest: measured ? largest : Number.NaN,
      similarity,
    }
  }
  const { whole, similarity, rectangles } = changes
  const rows = [row(whole, similarity), ...rectangles.map((change) => row(change, Number.NaN))]
  const column = (name: keyof (typeof rows)[number], unit?: string): TableColumn => ({
    name,
    values: Float64Array.from(rows, (row) => row[name]),
    ...(unit ? { unit } : {}),
  })
  return new Table(
    rows.length,
    [
      ...(['x', 'y', 'width', 'height'] as const).map((name) => column(name, 'pixel')),
      column('different'),
      column('mean', unit),
      column('largest', unit),
      column('similarity'),
      ...(color ? [column('ciede2000')] : []),
      ...(fit
        ? [
            ...(['withX', 'withY', 'withWidth', 'withHeight', 'shiftX', 'shiftY'] as const).map(
              (name) => column(name, 'pixel'),
            ),
            column('turn', 'degree'),
            column('scale'),
            column('mirrored'),
            column('variant'),
            column('same'),
            column('inside'),
          ]
        : []),
      ...(changes.noise ? [column('noise')] : []),
    ],
    [layout.axes[0].id, layout.axes[1].id],
  )
}
