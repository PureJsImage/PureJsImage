import type { Area, EngineImage, Scan, Tile } from '../../engine/types.ts'
import type { Layout } from '../step.ts'
import { sourceArea, wholeArea } from '../step.ts'
import { Table, type TableColumn } from '../table.ts'

/** Changed pixels that lie close together, and the smallest rectangle around them. */
interface Change {
  left: number
  top: number
  right: number
  bottom: number
  pixels: number
  sum: number
  largest: number
}

/** What the differences of all pixels add up to. */
export class Changes {
  /** Pixels that at least one image has, and those that differ. */
  readonly pixels: number
  readonly different: number
  /** Over all samples that both images have. */
  readonly sum: number
  readonly samples: number
  readonly largest: number
  readonly similarity: number
  /** The five largest changed rectangles. They do not overlap. */
  readonly rectangles: readonly Readonly<Change>[]
  constructor(values: Changes) {
    this.pixels = values.pixels
    this.different = values.different
    this.sum = values.sum
    this.samples = values.samples
    this.largest = values.largest
    this.similarity = values.similarity
    this.rectangles = values.rectangles
  }
}

const shown = 5
/** Changed pixels in one cell or in two that touch belong together. */
const smallest = 8
const mostCells = 2 ** 18

const cellsOf = ({ width, height }: Pick<Area, 'width' | 'height'>) => {
  let size = smallest
  while (Math.ceil(width / size) * Math.ceil(height / size) > mostCells) size *= 2
  return { size, across: Math.ceil(width / size), down: Math.ceil(height / size) }
}

/** Memory for the cells of an image. */
export function changeBytes(image: EngineImage) {
  const { across, down } = cellsOf(image)
  return across * down * (5 * 4 + 2 * 8)
}

/** Count the differences of all pixels in one pass. */
export function countChanges(image: EngineImage): Scan<Changes> {
  const { size, across, down } = cellsOf(image)
  const cells = across * down
  const count = new Uint32Array(cells)
  const left = new Uint32Array(cells).fill(0xffffffff)
  const top = new Uint32Array(cells).fill(0xffffffff)
  const right = new Uint32Array(cells)
  const bottom = new Uint32Array(cells)
  const sums = new Float64Array(cells)
  const most = new Float64Array(cells)
  let pixels = 0
  let samples = 0
  let different = 0
  let sum = 0
  let largest = 0
  let similar = 0
  let windows = 0
  return {
    add({ data, x: tileX, y: tileY, width, height, stride, channels }: Tile) {
      // Sums of one tile first. The tiles of a pass always have the same size.
      let tileSum = 0
      let tileSimilar = 0
      for (let row = 0; row < height; row++) {
        const y = tileY + row
        const line = Math.floor(y / size) * across
        for (let column = 0, i = row * stride; column < width; column++, i += channels) {
          const likeness = Number(data[i + 3])
          if (!Number.isNaN(likeness)) {
            tileSimilar += likeness
            windows++
          }
          const apart = Number(data[i])
          if (Number.isNaN(apart)) continue
          pixels++
          samples += Number(data[i + 2])
          if (apart === 0) continue
          different++
          const x = tileX + column
          const cell = line + Math.floor(x / size)
          count[cell] = (count[cell] ?? 0) + 1
          left[cell] = Math.min(left[cell] ?? 0, x)
          top[cell] = Math.min(top[cell] ?? 0, y)
          right[cell] = Math.max(right[cell] ?? 0, x + 1)
          bottom[cell] = Math.max(bottom[cell] ?? 0, y + 1)
          const all = Number(data[i + 1])
          tileSum += all
          sums[cell] = (sums[cell] ?? 0) + all
          // A sample that only one image has gives no number.
          if (apart === Number.POSITIVE_INFINITY) continue
          if (apart > largest) largest = apart
          if (apart > (most[cell] ?? 0)) most[cell] = apart
        }
      }
      sum += tileSum
      similar += tileSimilar
    },
    finish: () =>
      new Changes({
        pixels,
        different,
        sum,
        samples,
        largest,
        similarity: windows ? similar / windows : Number.NaN,
        rectangles: largestOf(
          join(across, down, count, (cell) => ({
            left: left[cell] ?? 0,
            top: top[cell] ?? 0,
            right: right[cell] ?? 0,
            bottom: bottom[cell] ?? 0,
            pixels: count[cell] ?? 0,
            sum: sums[cell] ?? 0,
            largest: most[cell] ?? 0,
          })),
        ),
      }),
  }
}

function include(change: Change, other: Readonly<Change>) {
  change.left = Math.min(change.left, other.left)
  change.top = Math.min(change.top, other.top)
  change.right = Math.max(change.right, other.right)
  change.bottom = Math.max(change.bottom, other.bottom)
  change.pixels += other.pixels
  change.sum += other.sum
  change.largest = Math.max(change.largest, other.largest)
}

/** Join cells with changes that touch, also at a corner. */
function join(across: number, down: number, count: Uint32Array, read: (cell: number) => Change) {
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
    changes.push(change)
  }
  return changes
}

const areaOf = ({ left, top, right, bottom }: Change) => (right - left) * (bottom - top)
const overlap = (a: Change, b: Change) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The largest rectangles, after those that overlap one of them became part of it. */
function largestOf(changes: readonly Change[]) {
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
  return found.sort((a, b) => areaOf(b) - areaOf(a) || a.top - b.top || a.left - b.left)
}

/** The whole image first, and then its largest changed rectangles. */
export function changeTable(
  changes: Changes,
  image: EngineImage,
  components: number,
  layout: Layout,
  unit?: string,
) {
  const { pixels, different, sum, samples, largest, similarity, rectangles } = changes
  const share = (part: number, all: number) => (all ? part / all : Number.NaN)
  const rows = [
    {
      ...sourceArea(layout, wholeArea(image)),
      different: share(different, pixels),
      mean: share(sum, samples),
      largest: samples ? largest : Number.NaN,
      similarity,
    },
    ...rectangles.map((change) => {
      const { left: x, top: y, right, bottom } = change
      const area = areaOf(change)
      return {
        ...sourceArea(layout, { x, y, width: right - x, height: bottom - y }),
        different: change.pixels / area,
        mean: change.sum / (area * components),
        largest: change.largest,
        similarity: Number.NaN,
      }
    }),
  ]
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
    ],
    [layout.axes[0].id, layout.axes[1].id],
  )
}
