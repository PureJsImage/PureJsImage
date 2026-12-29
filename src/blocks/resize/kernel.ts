import { checkedBackground } from '../../canvas-color.ts'
import { outputSize } from '../../convert/size.ts'
import { arrays, is64Bit, part } from '../../engine/tile.ts'
import type {
  Area,
  EngineImage,
  EngineValue,
  Samples,
  SampleType,
  Tile,
} from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import type { ResizeOptions } from '../../pipeline.ts'
import { resizePlan } from '../../resize.ts'
import type {
  ScientificAxisCoordinates,
  ScientificAxisDescriptor,
} from '../../scientific/dataset.ts'
import { digitsNote } from '../shared/measured.ts'
import {
  type Component,
  type Context,
  cut,
  given,
  isWide,
  type Layout,
  movedAxis,
  ownImage,
  ownValue,
  type Range,
  type Step,
  stepKey,
  under,
  wholeArea,
  windowOf,
  withoutObjects,
} from '../step.ts'
import {
  average64,
  averageColors,
  averageValues,
  cellEdges,
  middle,
  middles,
  pickMiddles,
} from './average.ts'

/** One side of the image: which source pixels each output pixel holds. */
interface Side {
  /** Pixels of the output. */
  readonly size: number
  /** Output pixels with a picture in them, and the border before them. */
  readonly filled: number
  readonly border: number
  /** Source pixels for each output pixel. */
  readonly step: number
  /** Pixels of the whole source at this size, and how many `cover` cuts off before the first one. */
  readonly whole: number
  readonly skipped: number
}

/** The same frame as `resize()` gives. */
function sides({ width, height }: EngineImage, options: ResizeOptions): readonly [Side, Side] {
  const plan = resizePlan(width, height, options)
  return [
    {
      size: plan.canvasWidth,
      filled: plan.contentWidth,
      border: plan.padX,
      step: width / plan.scaledWidth,
      whole: plan.scaledWidth,
      skipped: plan.cropX,
    },
    {
      size: plan.canvasHeight,
      filled: plan.contentHeight,
      border: plan.padY,
      step: height / plan.scaledHeight,
      whole: plan.scaledHeight,
      skipped: plan.cropY,
    },
  ]
}

/** Coordinates of the output pixels. A position without a rule for steps takes the nearest one. */
function resizeAxis(
  axis: ScientificAxisDescriptor,
  { size, border, step, skipped, whole }: Side,
): ScientificAxisDescriptor {
  const { coordinates } = axis
  const first = (0.5 - border + skipped) * step - 0.5
  const near = (values: readonly unknown[], i: number) => {
    const index = middle(i - border + skipped, values.length, whole)
    return values[Math.max(0, Math.min(values.length - 1, index))]
  }
  let made: ScientificAxisCoordinates
  if (coordinates.type === 'lookup')
    made = {
      ...coordinates,
      values: Array.from({ length: size }, (_, i) => Number(near(coordinates.values, i))),
    }
  else if (coordinates.type === 'labels')
    made = {
      ...coordinates,
      values: Array.from({ length: size }, (_, i) => String(near(coordinates.values, i))),
    }
  else {
    const { origin, step: old } =
      coordinates.type === 'linear' ? coordinates : { origin: 0, step: 1 }
    made = { type: 'linear', origin: origin + first * old, step: step * old }
  }
  return movedAxis(axis, size, made)
}

/** Above this many source pixels a side for each output pixel, one pass makes the whole result. */
const largeStep = 4
const passBlock = 256

interface Result {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly type: SampleType
  /** The samples of the border, one for each channel. */
  readonly border: readonly number[]
}

function blank({ channels, type, border }: Result, width: number, height: number): Samples {
  const data = new arrays[type](width * height * channels)
  const to: { [index: number]: number | bigint } = data
  if (border.some((value) => value !== 0)) {
    const fill = is64Bit(data) ? border.map((value) => BigInt(Math.round(value))) : border
    for (let i = 0; i < data.length; i++) to[i] = fill[i % channels] ?? 0
  }
  return data
}

/** How the source pixels become output pixels, and the part of the source that is needed. */
function reducer(
  { image, components }: Step,
  [across, down]: readonly [Side, Side],
  alone: boolean,
  precision: Context['precision'],
) {
  const numbers = image.kind === 'labels'
  const edges = (from: number, { whole, filled, skipped }: Side) => {
    const all = (numbers ? middles : cellEdges)(from, whole).subarray(skipped)
    const last = numbers ? (all[filled - 1] ?? 0) + 1 : (all[filled] ?? 0)
    const first = all[0] ?? 0
    return { first, size: last - first, list: alone ? all.map((edge) => edge - first) : all }
  }
  const x = edges(image.width, across)
  const y = edges(image.height, down)
  const needed: Area = { x: x.first, y: y.first, width: x.size, height: y.size }
  const columns = x.list
  const rows = y.list
  if (numbers) return { planes: 0, across: columns, down: rows, needed }
  const averager =
    (isWide(image.type) && image.kind !== 'mask') ||
    (image.type.startsWith('float') && image.kind === 'color')
      ? average64(components, columns, rows, image.type, image.kind === 'color', precision)
      : image.kind === 'color'
        ? averageColors(components, columns, rows)
        : averageValues(components, columns, rows, image.kind === 'mask')
  return { planes: averager.planes, across: columns, down: rows, needed, averager }
}

/** The output pixels of an area that hold a picture, counted without the border. */
function inner(area: Area, [across, down]: readonly [Side, Side]): Area {
  const x = Math.max(0, area.x - across.border)
  const y = Math.max(0, area.y - down.border)
  const right = Math.min(across.filled, area.x + area.width - across.border)
  const bottom = Math.min(down.filled, area.y + area.height - down.border)
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
}

/** Every output pixel on its own, from the source pixels below it. */
function smallSteps(
  context: Context,
  input: Step,
  shape: Omit<EngineImage, 'name' | 'compute' | 'needs' | 'inputs' | 'values' | 'keep'> & Result,
  frame: readonly [Side, Side],
): EngineImage {
  const [across, down] = frame
  const { image } = input
  const { channels } = shape
  const reduce = reducer(input, frame, false, context.precision)
  const { averager } = reduce
  return ownImage(context, {
    ...shape,
    keep: true,
    inputs: [image],
    values: [],
    // Samples in float64, their weights, and the sums of the averages.
    scratch: 8 * (3 + reduce.planes),
    needs(area) {
      const { x, y, width, height } = inner(area, frame)
      if (!width || !height) return { x: 0, y: 0, width: 1, height: 1 }
      const left = reduce.across[x] ?? 0
      const top = reduce.down[y] ?? 0
      const right = averager ? reduce.across[x + width] : (reduce.across[x + width - 1] ?? 0) + 1
      const bottom = averager ? reduce.down[y + height] : (reduce.down[y + height - 1] ?? 0) + 1
      return { x: left, y: top, width: (right ?? 0) - left, height: (bottom ?? 0) - top }
    },
    compute(area, [tile]) {
      if (!tile) throw invalidInput('resize needs an image')
      const data = blank(shape, area.width, area.height)
      const stride = area.width * channels
      const cells = inner(area, frame)
      if (cells.width && cells.height) {
        const x = cells.x + across.border - area.x
        const y = cells.y + down.border - area.y
        const start = y * stride + x * channels
        if (averager) {
          const sums = new Float64Array(averager.planes * cells.width * cells.height)
          averager.add(tile, cells, sums)
          averager.write(cells, sums, cells.height, data, start, stride)
        } else pickMiddles(tile, reduce.across, reduce.down, cells, data, start, stride)
      }
      return { ...area, channels, stride, data }
    },
  })
}

class Whole {
  readonly tile: Tile
  constructor(tile: Tile) {
    this.tile = tile
  }
}

/** The complete result from one pass. It needs memory for the result and not for the source. */
function onePass(
  context: Context,
  input: Step,
  shape: Result & { readonly key: string },
  [across, down]: readonly [Side, Side],
): EngineValue<Whole> {
  const { width, height, channels, type } = shape
  const reduce = reducer(input, [across, down], true, context.precision)
  const { averager } = reduce
  // `cover` leaves out a part of the source, which is not read then.
  const { image } = cut(context, input, `${shape.key}/kept`, reduce.needed)
  const rows = Math.min(down.filled, Math.ceil(passBlock / down.step) + 2)
  const planes = averager?.planes ?? 0
  const row = across.filled * rows
  return ownValue(context, {
    key: `${shape.key}:all`,
    needs: [],
    image,
    block: passBlock,
    bytes:
      width * height * channels * arrays[type].BYTES_PER_ELEMENT +
      8 * planes * row +
      8 * 3 * passBlock * passBlock,
    begin() {
      const data = blank(shape, width, height)
      const stride = width * channels
      const start = down.border * stride + across.border * channels
      const sums = new Float64Array(planes * row)
      let top = 0
      return {
        add(tile) {
          const cells = { x: 0, y: top, width: across.filled, height: rows }
          if (!averager) {
            const all = { x: 0, y: 0, width: across.filled, height: down.filled }
            pickMiddles(tile, reduce.across, reduce.down, all, data, start, stride)
            return
          }
          averager.add(tile, cells, sums)
          if (tile.x + tile.width < image.width) return
          // Write the rows that are complete, and keep the sums of the one below them.
          let done = 0
          const bottom = tile.y + tile.height
          while (top + done < down.filled && (reduce.down[top + done + 1] ?? 0) <= bottom) done++
          averager.write(cells, sums, done, data, start + top * stride, stride)
          for (let plane = 0; plane < planes; plane++) {
            const from = plane * row
            sums.copyWithin(from, from + done * across.filled, from + row)
            sums.fill(0, from + row - done * across.filled, from + row)
          }
          top += done
        },
        finish: () => new Whole({ x: 0, y: 0, width, height, channels, stride, data }),
      }
    },
  })
}

const small = /^u?int(?:8|16)$/u

/** `#ff8000` as samples of this type. */
function borderColor(color: string, [black, white]: Range, components: readonly Component[]) {
  const value = Number.parseInt(color.slice(1), 16)
  const parts = [value >> 16, (value >> 8) & 255, value & 255, 255]
  return components.map((_, i) => black + ((parts[i] ?? 255) / 255) * (white - black))
}

/** Make an image smaller. Earlier images shrink with it, so that `outline` can still draw on them. */
export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const made = shrink(input, values, context)
  if (made === input) return input
  const earlier = new Map<string, Step>()
  for (const [name, image] of context.images) {
    const part = image === input ? undefined : under(context, input, image)
    if (image === input) earlier.set(name, made)
    else if (part) earlier.set(name, shrink(part, values, context))
  }
  return { ...made, earlier }
}

export function shrink(input: Step, values: OperationJsonObject, context: Context): Step {
  const { width, height, background = '#ffffff' } = values
  const fit =
    values.fit === 'cover' || values.fit === 'contain' || values.fit === 'fill'
      ? values.fit
      : 'inside'
  if (fit !== 'inside' && (width === undefined || height === undefined))
    throw invalidInput(`"fit": "${fit}" needs both "width" and "height".`)
  const { image, layout, components } = input
  const color = background === 'transparent' ? background : checkedBackground(background)
  const size = outputSize(
    image,
    {
      fit,
      ...(width === undefined ? {} : { width: Number(width) }),
      ...(height === undefined ? {} : { height: Number(height) }),
    },
    color,
  )
  if (!size.resize) return input
  const frame = sides(image, size.resize)
  const [across, down] = frame
  const { kind, place } = image
  const { resizeFor } = context
  const key = stepKey(input, context, resizeFor ? { ...values, resizeFor } : values)
  const drawn = kind === 'color'
  const newLayout: Layout = {
    ...layout,
    x: layout.x / across.step - across.border + across.skipped,
    y: layout.y / down.step - down.border + down.skipped,
    scaleX: layout.scaleX * across.step,
    scaleY: layout.scaleY * down.step,
    // Later windows count resized pixels.
    factorX: 1,
    factorY: 1,
    axes: [resizeAxis(layout.axes[0], across), resizeAxis(layout.axes[1], down)],
  }
  const newPlace = {
    space: place.space,
    x: place.x + (across.skipped - across.border) * across.step * place.stepX,
    y: place.y + (down.skipped - down.border) * down.step * place.stepY,
    stepX: place.stepX * across.step,
    stepY: place.stepY * down.step,
  }
  const { smaller } = input
  const { ranges, ...rest } = withoutObjects(input)
  const result = {
    ...rest,
    ...(kind === 'values' ? windowOf(input) : {}),
    layout: newLayout,
    notes: [...input.notes, ...digitsNote(image, context, false)],
  }

  // A photo border turns gray into RGB too early for a palette. Keep the values
  // and let the painter give the missing border samples their background color.
  const photo =
    resizeFor === 'palette' && kind === 'values'
      ? undefined
      : smaller?.({ ...size, resize: size.resize, deep: resizeFor === 'deep' }, wholeArea(image))
  if (photo) {
    const { components, ranges, ...pixels } = photo
    const { width, height } = size
    return {
      ...result,
      ...(image.type === 'uint16' &&
        image.channels === 1 &&
        (width > across.filled || height > down.filled) && {
          grayContent(tile: Tile) {
            const cells = inner(tile, frame)
            return part(tile, { ...cells, x: cells.x + across.border, y: cells.y + down.border })
          },
        }),
      components,
      ranges,
      image: ownImage(context, {
        values: [],
        ...pixels,
        key,
        width,
        height,
        place: newPlace,
        channels: components.length,
        keep: true,
        inputs: [],
        needs: (area) => area,
      }),
    }
  }

  if (color === 'transparent') throw invalidInput('Use a solid background with measured values.')

  // Averages of whole numbers have a fraction. Colors are rounded, as in a photo.
  const type: SampleType =
    drawn || kind === 'labels'
      ? image.type
      : kind === 'mask' || small.test(image.type) || image.type === 'float32'
        ? 'float32'
        : 'float64'
  const outside = drawn
    ? borderColor(color, ranges?.[0] ?? [0, 1], components)
    : components.map(() => (kind === 'labels' ? 0 : Number.NaN))
  const shape = {
    key,
    width: size.width,
    height: size.height,
    place: newPlace,
    channels: components.length,
    type,
    border: outside,
    ...(image.compact === 'filtered' ? { compact: image.compact } : {}),
    kind: kind === 'mask' ? ('values' as const) : kind,
    ...(image.missing && type === image.type && kind !== 'values'
      ? { missing: image.missing }
      : {}),
  }
  const made = {
    ...result,
    components: drawn ? components : components.map((item) => ({ ...item, missing: [] })),
    ...(ranges ? { ranges } : {}),
  }
  if (Math.max(across.step, down.step) <= largeStep)
    return { ...made, image: smallSteps(context, input, shape, frame) }

  const all = onePass(context, input, shape, frame)
  const { border: _border, ...facts } = shape
  return {
    ...made,
    image: ownImage(context, {
      ...facts,
      keep: false,
      inputs: [],
      values: [all],
      needs: (area) => area,
      compute: (area, _inputs, [found]) => part(given(found, Whole).tile, area),
    }),
  }
}
