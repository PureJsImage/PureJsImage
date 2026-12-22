import { arrays } from '../../engine/tile.ts'
import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import {
  around,
  type Context,
  cut,
  given,
  kindNames,
  ownImage,
  type Range,
  type Step,
  stepKey,
} from '../step.ts'

/**
 * Find the pixels of an object that have another object, the background or the image border within
 * `line` pixels. The result is 1 for an edge, row by row.
 */
export function findEdges(objects: Tile, { x, y, width, height }: Area, line: number) {
  const span = 2 * line + 1
  const { data, stride } = objects
  const left = objects.x - x + line
  const top = objects.y - y + line
  // Outside the image is background, so an object is closed at the border.
  const at = (column: number, row: number) =>
    column < left || column >= left + objects.width
      ? 0
      : Number(data[(row - top) * stride + column - left] ?? 0)
  // For each column: rows in a line whose whole width holds the same object, and that object.
  const streaks = new Uint32Array(width)
  const owners = new Float64Array(width)
  const own = new Float64Array((line + 1) * width)
  const edges = new Uint8Array(width * height)
  for (let row = 0; row < height + 2 * line; row++) {
    const inside = row >= top && row < top + objects.height
    let same = 0
    let last = 0
    for (let column = 0; column < width + 2 * line; column++) {
      const value = inside ? at(column, row) : 0
      same = value && value === last ? same + 1 : value ? 1 : 0
      last = value
      const to = column - 2 * line
      if (to < 0) continue
      streaks[to] = same < span ? 0 : value === owners[to] ? (streaks[to] ?? 0) + 1 : 1
      owners[to] = value
    }
    // Remember the middle column of each window until its last row is known.
    const kept = (row % (line + 1)) * width
    for (let i = 0; i < width; i++) own[kept + i] = inside ? at(i + line, row) : 0
    const output = row - 2 * line
    if (output < 0) continue
    const middle = ((row - line) % (line + 1)) * width
    for (let i = 0; i < width; i++)
      if (own[middle + i] && (streaks[i] ?? 0) < span) edges[output * width + i] = 1
  }
  return edges
}

const byteRange: Range = [0, 255]

/** Draw the edges of a mask or of numbered objects on an earlier image. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const objects = input.objects ?? input
  const { image, layout } = objects
  if (image.kind !== 'mask' && image.kind !== 'labels')
    throw invalidInput(
      `outline draws objects, and this image holds ${kindNames[image.kind]}. Use threshold or objects first.`,
    )
  const named = context.images.get(String(values.on))
  if (!named) throw invalidInput(`There is no earlier image named "${String(values.on)}".`)
  if (layout.scaleX !== named.layout.scaleX || layout.scaleY !== named.layout.scaleY)
    throw invalidInput(
      `"${String(values.on)}" has another size than the objects. Name the step that resizes, and set "on" to that name.`,
    )
  const x = layout.x - named.layout.x
  const y = layout.y - named.layout.y
  if (!Number.isInteger(x) || !Number.isInteger(y))
    throw invalidInput(
      `The pixels of "${String(values.on)}" lie between those of the objects. Set "on" to the name of the step that uses match.`,
    )
  const { width, height, place } = image
  if (x < 0 || y < 0 || x + width > named.image.width || y + height > named.image.height)
    throw invalidInput('Draw on an image that covers every object.')
  const covered = `${named.image.key}/under ${x} ${y} ${width} ${height}`
  const picture = cut(context, named, covered, { x, y, width, height })
  // The width counts full-resolution pixels. A line is at least one sample wide.
  const factor = Math.sqrt(layout.factorX * layout.factorY)
  const line = Math.max(1, Math.round(Number(values.width) / factor))
  const channels = shownChannels(picture.image)
  const paint = painter(picture)
  const [green, blue] = channels === 1 ? [0, 0] : [1, 2]
  const drawn = ownImage(context, {
    key: `${stepKey(input, context, { width: values.width ?? 1 })} on ${picture.image.key}`,
    width,
    height,
    place,
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    inputs: [image, picture.image],
    values: [rangeOf(context, picture)],
    scratch: 8,
    needs: (area, input) => (input ? area : around(image, area, line)),
    compute(area, [marked, below], [range]) {
      if (!marked || !below) throw invalidInput('outline needs objects and a picture')
      const shown = paint(below, given(range, Float64Array))
      const edges = findEdges(marked, area, line)
      const data = new arrays.uint8(area.width * area.height * 3)
      for (let i = 0, from = 0, to = 0; i < edges.length; i++, from += channels, to += 3) {
        const edge = edges[i] === 1
        data[to] = edge ? 0 : (shown[from] ?? 0)
        data[to + 1] = edge ? 255 : (shown[from + green] ?? 0)
        data[to + 2] = edge ? 0 : (shown[from + blue] ?? 0)
      }
      return { ...area, channels: 3, stride: area.width * 3, data }
    },
  })
  const { objects: _objects, ...rest } = input
  return {
    ...rest,
    image: drawn,
    components: (['red', 'green', 'blue'] as const).map((kind) => ({
      id: kind,
      kind,
      missing: [],
    })),
    ranges: [byteRange, byteRange, byteRange],
  }
}
