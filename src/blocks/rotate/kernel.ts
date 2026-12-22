import { arrays, blankTile } from '../../engine/tile.ts'
import type { Area, EngineImage, SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { normalizedRotation, rotationDimensions } from '../../pipeline.ts'
import { lengthUnit } from '../../writers/units.ts'
import { digitsNote } from '../shared/measured.ts'
import { northFirst, readDown, turned, withEarlier, withoutTiles } from '../shared/turn.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import {
  type Component,
  type Context,
  type Layout,
  ownImage,
  pictureLayout,
  type Range,
  type Step,
  stepKey,
  wholeArea,
  withoutObjects,
} from '../step.ts'

interface Size {
  readonly width: number
  readonly height: number
}

/** Both images around their middles, and the angle between them. */
interface Angle {
  readonly cosine: number
  readonly sine: number
  readonly from: Size
  readonly to: Size
}

/**
 * Where the middle of new pixels lies in the image. The middle of its first pixel is at 0. A row
 * needs `startX` and `startY` once, and then a product for each pixel.
 */
const startX = ({ sine, from, to }: Angle, y: number) =>
  sine * (y + 0.5 - to.height / 2) + from.width / 2 - 0.5
const startY = ({ cosine, from, to }: Angle, y: number) =>
  cosine * (y + 0.5 - to.height / 2) + from.height / 2 - 0.5

/** The pixels that an area is made from, with one more on every side for rounding. */
function neededFor(angle: Angle, { x, y, width, height }: Area): Area {
  const { cosine, sine, from, to } = angle
  const columns = [x, x + width - 1].map((column) => column + 0.5 - to.width / 2)
  const rows = [y, y + height - 1]
  const side = (values: readonly number[], size: number) => {
    const first = Math.max(0, Math.floor(Math.min(...values)) - 1)
    return [first, Math.min(size, Math.floor(Math.max(...values)) + 3) - first] as const
  }
  const each = (value: (column: number, row: number) => number) =>
    rows.flatMap((row) => columns.map((column) => value(column, row)))
  const [left, wide] = side(
    each((column, row) => cosine * column + startX(angle, row)),
    from.width,
  )
  const [top, tall] = side(
    each((column, row) => -sine * column + startY(angle, row)),
    from.height,
  )
  // Nothing of the image lies under a corner, and a tile cannot be empty.
  if (wide <= 0 || tall <= 0) return { x: 0, y: 0, width: 1, height: 1 }
  return { x: left, y: top, width: wide, height: tall }
}

/** Marks and numbers cannot be mixed, so each new pixel takes the one below its middle. */
function pickNearest(angle: Angle, input: Tile, output: Tile) {
  const { cosine, sine, from, to } = angle
  const values: { readonly [index: number]: number | bigint } = input.data
  const made: { [index: number]: number | bigint } = output.data
  const { x, y, width, height, channels } = output
  for (let row = 0, i = 0; row < height; row++) {
    const firstX = startX(angle, y + row) + 0.5
    const firstY = startY(angle, y + row) + 0.5
    for (let column = 0; column < width; column++, i += channels) {
      const out = x + column + 0.5 - to.width / 2
      const left = Math.floor(cosine * out + firstX)
      const top = Math.floor(-sine * out + firstY)
      if (left < 0 || top < 0 || left >= from.width || top >= from.height) continue
      const at = (top - input.y) * input.stride + (left - input.x) * channels
      for (let c = 0; c < channels; c++) made[i + c] = values[at + c] ?? 0
    }
  }
}

/**
 * The weighted mean of the four nearest samples that are present. A pixel is missing when the
 * sample below its middle is missing or outside the image.
 */
function mixValues(
  angle: Angle,
  input: Tile,
  { missing, channel }: Reading,
  buffer: ReturnType<typeof scratch>,
  output: Tile,
) {
  const { cosine, sine, from, to } = angle
  const { x, y, width, height, channels, data } = output
  if (!(data instanceof Float32Array || data instanceof Float64Array)) return
  const { samples } = readWindow(input, input, { channel, missing }, 0, 0, buffer)
  const stride = input.width
  for (let row = 0, i = channel; row < height; row++) {
    const firstX = startX(angle, y + row)
    const firstY = startY(angle, y + row)
    for (let column = 0; column < width; column++, i += channels) {
      const out = x + column + 0.5 - to.width / 2
      const sourceX = cosine * out + firstX
      const sourceY = -sine * out + firstY
      const nearX = Math.floor(sourceX + 0.5)
      const nearY = Math.floor(sourceY + 0.5)
      data[i] = Number.NaN
      if (nearX < 0 || nearY < 0 || nearX >= from.width || nearY >= from.height) continue
      if (Number.isNaN(samples[(nearY - input.y) * stride + nearX - input.x])) continue
      const left = Math.floor(sourceX)
      const top = Math.floor(sourceY)
      const shareX = sourceX - left
      const shareY = sourceY - top
      // The edge repeats, which gives its samples the weight of those that are not there.
      const x0 = Math.max(0, left) - input.x
      const x1 = Math.min(from.width - 1, left + 1) - input.x
      const above = (Math.max(0, top) - input.y) * stride
      const below = (Math.min(from.height - 1, top + 1) - input.y) * stride
      let sum = 0
      let present = 0
      for (let tap = 0; tap < 4; tap++) {
        const value = samples[(tap < 2 ? above : below) + (tap & 1 ? x1 : x0)] ?? 0
        if (Number.isNaN(value)) continue
        const weight = (tap & 1 ? shareX : 1 - shareX) * (tap < 2 ? 1 - shareY : shareY)
        sum += value * weight
        present += weight
      }
      data[i] = sum / present
    }
  }
}

/** Colors count by their opacity. Outside the image and at missing samples it is 0. */
function mixColors(
  angle: Angle,
  input: Tile,
  components: readonly Component[],
  opaque: number,
  buffers: readonly ReturnType<typeof scratch>[],
  output: Tile,
) {
  const { cosine, sine, from, to } = angle
  const { x, y, width, height, data } = output
  if (data instanceof BigInt64Array || data instanceof BigUint64Array) return
  const whole = !(data instanceof Float32Array || data instanceof Float64Array)
  const planes = components.map(({ missing }, channel) => {
    const buffer = buffers[channel] ?? scratch()
    return readWindow(input, input, { channel, missing }, 0, 0, buffer).samples
  })
  const [red = new Float64Array(0), , , alphas] = planes
  const stride = input.width
  const sums = new Float64Array(3)
  for (let row = 0, i = 0; row < height; row++) {
    const firstX = startX(angle, y + row)
    const firstY = startY(angle, y + row)
    for (let column = 0; column < width; column++, i += 4) {
      const out = x + column + 0.5 - to.width / 2
      const sourceX = cosine * out + firstX
      const sourceY = -sine * out + firstY
      const left = Math.floor(sourceX)
      const top = Math.floor(sourceY)
      if (left < -1 || top < -1 || left >= from.width || top >= from.height) continue
      const shareX = sourceX - left
      const shareY = sourceY - top
      let alpha = 0
      sums.fill(0)
      for (let tap = 0; tap < 4; tap++) {
        const tapX = left + (tap & 1)
        const tapY = top + (tap >> 1)
        if (tapX < 0 || tapY < 0 || tapX >= from.width || tapY >= from.height) continue
        const at = (tapY - input.y) * stride + tapX - input.x
        if (Number.isNaN(red[at])) continue
        const weight =
          (tap & 1 ? shareX : 1 - shareX) *
          (tap < 2 ? 1 - shareY : shareY) *
          (alphas ? (alphas[at] ?? 0) / opaque : 1)
        alpha += weight
        for (let c = 0; c < 3; c++) sums[c] = (sums[c] ?? 0) + (planes[c]?.[at] ?? 0) * weight
      }
      if (!alpha) continue
      for (let c = 0; c < 3; c++) {
        const value = (sums[c] ?? 0) / alpha
        data[i + c] = whole ? Math.round(value) : value
      }
      data[i + 3] = whole ? Math.round(alpha * opaque) : alpha * opaque
    }
  }
}

/** Pixel sizes that also hold for the turned image: one unit of length, the same both ways. */
function turnedLayout(
  { layout: { axes, factorX, factorY } }: Step,
  name: string,
  size: Size,
): Layout {
  const picture = pictureLayout(name, size.width, size.height)
  const [{ unit, coordinates: x }, { unit: other, coordinates: y }] = axes
  const scale = factorX === factorY ? factorX : 1
  const layout = { ...picture, scaleX: scale, scaleY: scale, factorX: scale, factorY: scale }
  if (!unit || unit !== other || !lengthUnit(unit)) return layout
  if (x.type !== 'linear' || y.type !== 'linear') return layout
  const [stepX, stepY] = [Math.abs(x.step), Math.abs(y.step)]
  if (Math.abs(stepX / stepY - 1) > 1e-3) return layout
  const coordinates = { type: 'linear', origin: 0, step: stepX } as const
  const [across, down] = picture.axes
  return {
    ...layout,
    axes: [
      { ...across, unit, coordinates },
      { ...down, unit, coordinates },
    ],
  }
}

/** Turned images fit when the same pixels were turned by the same angle. */
function turnedSpace({ place, width, height }: EngineImage, degrees: number) {
  const { space, x, y, stepX, stepY } = place
  const [, file = 'pixels of file 0', grid = space] =
    /^(pixels of file \d+), (.*)$/u.exec(space) ?? []
  return `${file}, ${width} x ${height} at ${x} ${y} by ${stepX} ${stepY} of ${grid}, turned by ${degrees}`
}

const small = /^u?int(?:8|16)$/u
const mixedType = ({ type }: EngineImage): SampleType =>
  small.test(type) || type === 'float32' ? 'float32' : 'float64'

function slanted(context: Context, input: Step, key: string, degrees: number): Step {
  const step = northFirst(context, input)
  const { image, components } = step
  const { kind } = image
  const to = rotationDimensions(image.width, image.height, degrees)
  const radians = (degrees * Math.PI) / 180
  const angle = { cosine: Math.cos(radians), sine: Math.sin(radians), from: image, to }
  const { ranges, map: _map, ...rest } = withoutObjects(step)
  const { table } = step
  const { missing: _missing, ...shape } = withoutTiles(image)
  const marks = kind === 'mask' || kind === 'labels'
  const color = kind === 'color'
  const alpha: Component = components[3] ?? { id: 'alpha', kind: 'alpha', missing: [] }
  const opaque =
    ranges?.[3]?.[1] ??
    (image.type.startsWith('float') ? 1 : 2 ** (8 * arrays[image.type].BYTES_PER_ELEMENT) - 1)
  const plain = components.map((component) => ({ ...component, missing: [] }))
  const full: Range = [0, opaque]
  const [red, green, blue] = ranges ?? []
  const space = turnedSpace(image, degrees)
  const buffers = components.map(() => scratch())
  const [buffer = scratch()] = buffers
  const type = marks || color ? image.type : mixedType(image)
  const channels = color ? 4 : image.channels
  return {
    ...rest,
    ...(table ? { table } : {}),
    components: color
      ? [...plain.slice(0, 3), { ...alpha, missing: [] }]
      : marks
        ? components
        : plain,
    ...(color && red && green && blue
      ? { ranges: [red, green, blue, full] }
      : ranges && !color
        ? { ranges }
        : {}),
    layout: turnedLayout(step, space, to),
    image: ownImage(context, {
      ...shape,
      ...to,
      key,
      type,
      channels,
      place: { space, x: 0, y: 0, stepX: 1, stepY: 1 },
      keep: true,
      // Samples in float64: all of a color at once, and otherwise one component after the other.
      scratch: marks ? 0 : 8 * (color ? components.length : 1),
      inputs: [image],
      values: readDown(context, image, wholeArea(image)),
      needs: (area) => neededFor(angle, area),
      compute(area, [tile]) {
        const output = blankTile({ type, channels }, area)
        if (!tile) throw invalidInput('There are no pixels to turn')
        if (marks) pickNearest(angle, tile, output)
        else if (color) mixColors(angle, tile, components, opaque, buffers, output)
        else
          for (const [channel, { missing }] of components.entries())
            mixValues(angle, tile, { channel, missing }, buffer, output)
        return output
      },
    }),
  }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const degrees = normalizedRotation(Number(values.degrees))
  if (degrees === 0) return input
  const keyOf = (step: Step) => stepKey(step, context, { degrees })
  if (degrees % 90 === 0) {
    const turn = { swap: degrees !== 180, flipX: degrees !== 270, flipY: degrees !== 90 }
    return withEarlier(context, input, (context, step) =>
      turned(context, northFirst(context, step), keyOf(step), turn),
    )
  }
  const made = withEarlier(context, input, (context, step) =>
    slanted(context, step, keyOf(step), degrees),
  )
  const note = `Positions count pixels of the image after step ${context.step} (${context.block}), not of the input.`
  const digits = ['mask', 'labels'].includes(input.image.kind)
    ? []
    : digitsNote(input.image, context)
  return { ...made, notes: [...made.notes, note, ...digits] }
}
