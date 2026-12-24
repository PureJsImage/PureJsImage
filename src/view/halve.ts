import { present, presentColor, presentWide } from '../blocks/shared/markers.ts'
import type { Markers } from '../blocks/shared/window.ts'
import {
  type Context,
  type Layout,
  movedAxis,
  ownImage,
  type Step,
  windowOf,
  withoutObjects,
} from '../blocks/step.ts'
import { blankTile } from '../engine/tile.ts'
import type { Area, EngineImage, SampleType, Tile } from '../engine/types.ts'
import { invalidInput } from '../errors.ts'
import type { ScientificAxisCoordinates, ScientificAxisDescriptor } from '../scientific/dataset.ts'

/** Half of a side. The last pixel of an odd side has no partner. */
export const halfOf = (length: number) => Math.ceil(length / 2)

type Numbers = Exclude<Tile['data'], BigInt64Array | BigUint64Array>

/** Samples from a pixel to its neighbours. At the edge of an odd side a pixel is its own neighbour. */
const right = (tile: Tile, column: number) => (2 * column + 1 < tile.width ? tile.channels : 0)
const below = (tile: Tile, row: number) => (2 * row + 1 < tile.height ? tile.stride : 0)

/** Whole numbers without missing samples. This is the loop that a photo spends its time in. */
function averageBytes(input: Tile, from: Uint8Array, output: Tile, to: Uint8Array) {
  const { channels } = input
  const { width, height } = output
  const pairs = input.width >> 1
  for (let row = 0; row < height; row++) {
    const down = below(input, row)
    let a = 2 * row * input.stride
    let at = row * output.stride
    for (let end = at + pairs * channels; at < end; a += channels)
      for (let c = 0; c < channels; c++, a++, at++)
        to[at] =
          ((from[a] ?? 0) +
            (from[a + channels] ?? 0) +
            (from[a + down] ?? 0) +
            (from[a + down + channels] ?? 0) +
            2) >>
          2
    if (pairs < width)
      for (let c = 0; c < channels; c++, a++, at++)
        to[at] = ((from[a] ?? 0) + (from[a + down] ?? 0) + 1) >> 1
  }
}

/** To the nearest whole number, and away from zero at a half, as GDAL does. */
const nearest = (value: number) => (value < 0 ? -Math.floor(0.5 - value) : Math.floor(value + 0.5))

const isMissing = (value: number, markers: Markers) => {
  if (value - value !== 0) return true
  for (let i = 0; i < markers.length; i++) if (value === markers[i]) return true
  return false
}

/** Each component on its own. A sample is missing only when all four are. */
function averageValues(
  input: Tile,
  from: Numbers,
  output: Tile,
  to: Numbers,
  markers: readonly Markers[],
  whole: boolean,
) {
  const { channels } = input
  const { width, height } = output
  for (let c = 0; c < channels; c++) {
    const missing = markers[c] ?? []
    const blank = whole ? Number(missing[0] ?? 0) : Number.NaN
    for (let row = 0; row < height; row++) {
      const down = below(input, row)
      let a = 2 * row * input.stride + c
      let at = row * output.stride + c
      for (let x = 0; x < width; x++, a += 2 * channels, at += channels) {
        const across = right(input, x)
        let sum = 0
        let count = 0
        for (let k = 0; k < 4; k++) {
          const value = from[a + (k & 1) * across + (k >> 1) * down] ?? 0
          if (isMissing(value, missing)) continue
          sum += value
          count++
        }
        const mean = sum / count
        to[at] = !count ? blank : whole ? nearest(mean) : mean
        if (count && missing.length) to[at] = present(to, to[at] ?? 0, mean, missing)
      }
    }
  }
}

/**
 * Colors together. A pixel is missing only when all of its colors are, and a transparent pixel does
 * not color its neighbours.
 */
function averageColors(
  input: Tile,
  from: Numbers,
  output: Tile,
  to: Numbers,
  markers: readonly Markers[],
  whole: boolean,
) {
  const { channels } = input
  const { width, height } = output
  const alpha = channels === 4
  const marked = markers.some((m) => m.length)
  const round = (value: number) => (whole ? Math.floor(value + 0.5) : value)
  for (let row = 0; row < height; row++) {
    const down = below(input, row)
    let a = 2 * row * input.stride
    let at = row * output.stride
    for (let x = 0; x < width; x++, a += 2 * channels, at += channels) {
      const across = right(input, x)
      let red = 0
      let green = 0
      let blue = 0
      let weight = 0
      let opacity = 0
      let count = 0
      for (let k = 0; k < 4; k++) {
        const i = a + (k & 1) * across + (k >> 1) * down
        const r = from[i] ?? 0
        const g = from[i + 1] ?? 0
        const b = from[i + 2] ?? 0
        // One color that is not a number would spoil the whole average.
        if (r - r !== 0 || g - g !== 0 || b - b !== 0) continue
        if (
          isMissing(r, markers[0] ?? []) &&
          isMissing(g, markers[1] ?? []) &&
          isMissing(b, markers[2] ?? [])
        )
          continue
        const w = alpha ? (from[i + 3] ?? 0) : 1
        red += r * w
        green += g * w
        blue += b * w
        weight += w
        opacity += w
        count++
      }
      for (let c = 0; c < 3; c++) {
        const mean = (c === 0 ? red : c === 1 ? green : blue) / weight
        const blank = count ? 0 : whole ? Number(markers[c]?.[0] ?? 0) : Number.NaN
        to[at + c] = weight ? round(mean) : blank
      }
      if (marked && weight) presentColor(to, at, markers, red / weight)
      if (alpha) to[at + 3] = count ? round(opacity / count) : 0
    }
  }
}

/** The share of marked pixels. The first time every sample that is not zero counts as marked. */
function averageMarks(input: Tile, output: Tile, to: Numbers, missing: Markers, shares: boolean) {
  const { data: from, channels } = input
  const { width, height } = output
  for (let row = 0, at = 0; row < height; row++) {
    const down = below(input, row)
    let a = 2 * row * input.stride
    for (let x = 0; x < width; x++, a += 2 * channels, at++) {
      const across = right(input, x)
      let sum = 0
      let count = 0
      for (let k = 0; k < 4; k++) {
        const value = Number(from[a + (k & 1) * across + (k >> 1) * down] ?? 0)
        if (isMissing(value, missing)) continue
        sum += shares ? value : value ? 1 : 0
        count++
      }
      to[at] = count ? sum / count : Number.NaN
    }
  }
}

/** 64-bit whole numbers, added without rounding. */
function averageWide(input: Tile, output: Tile, markers: readonly Markers[]) {
  const { data: from, channels } = input
  const { data: to, width, height } = output
  const wide = to instanceof BigInt64Array || to instanceof BigUint64Array ? to : undefined
  if (!wide) return
  for (let row = 0, at = 0; row < height; row++) {
    const down = below(input, row)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < channels; c++, at++) {
        const a = 2 * row * input.stride + 2 * x * channels + c
        const across = right(input, x)
        const missing = markers[c] ?? []
        let sum = 0n
        let count = 0n
        for (let k = 0; k < 4; k++) {
          const value = BigInt(from[a + (k & 1) * across + (k >> 1) * down] ?? 0)
          if (missing.includes(value)) continue
          sum += value
          count++
        }
        // Division drops the fraction. Half of the count more gives the nearest whole number.
        const size = sum < 0n ? -sum : sum
        const near = count ? (2n * size + count) / (2n * count) : 0n
        const mean = sum < 0n ? -near : near
        wide[at] = count ? presentWide(wide, mean, sum, count, missing) : BigInt(missing[0] ?? 0)
      }
  }
}

/** Numbers of objects cannot be averaged. Take the pixel right after the middle of the four. */
function pickLabels(input: Tile, output: Tile) {
  const { data: from } = input
  const to: { [index: number]: number | bigint } = output.data
  for (let row = 0, at = 0; row < output.height; row++) {
    const line = 2 * row * input.stride + below(input, row)
    for (let x = 0; x < output.width; x++, at++)
      to[at] = from[line + 2 * x * input.channels + right(input, x)] ?? 0
  }
}

type Reduced = Pick<EngineImage, 'kind' | 'channels' | 'type'>

/** Shares of a mask need a fraction. Everything else keeps its type. */
export const halfType = ({ kind, type }: Pick<EngineImage, 'kind' | 'type'>): SampleType =>
  kind === 'mask' ? 'float32' : type

/**
 * Make a tile of half the size. The first sample of `input` lies at an even row and column of the
 * image. An odd width or height is allowed only at the right and lower edge of the image.
 */
export function halve(image: Reduced, markers: readonly Markers[], input: Tile): Tile {
  const { kind, channels, type } = image
  const area = {
    x: input.x / 2,
    y: input.y / 2,
    width: halfOf(input.width),
    height: halfOf(input.height),
  }
  const output = blankTile({ channels, type: halfType(image) }, area)
  const { data: from } = input
  const { data: to } = output
  if (kind === 'labels') pickLabels(input, output)
  else if (to instanceof BigInt64Array || to instanceof BigUint64Array)
    averageWide(input, output, markers)
  else if (kind === 'mask') averageMarks(input, output, to, markers[0] ?? [], type === 'float32')
  else if (from instanceof BigInt64Array || from instanceof BigUint64Array)
    throw invalidInput('This image cannot be made smaller')
  else {
    const whole = !type.startsWith('float')
    const alpha = kind === 'color' && channels === 4
    const plain = !alpha && markers.every((marker) => !marker.length)
    if (plain && from instanceof Uint8Array && to instanceof Uint8Array)
      averageBytes(input, from, output, to)
    else if (kind === 'color') averageColors(input, from, output, to, markers, whole)
    else averageValues(input, from, output, to, markers, whole)
  }
  return output
}

/** The pixels of an image under a rectangle of its half. */
export const twice = (
  { width, height }: { readonly width: number; readonly height: number },
  area: Area,
): Area => ({
  x: 2 * area.x,
  y: 2 * area.y,
  width: Math.min(width - 2 * area.x, 2 * area.width),
  height: Math.min(height - 2 * area.y, 2 * area.height),
})

/** Positions of pixels that are `factor` pixels wide. A list of values keeps the middle ones. */
function widerAxis(
  axis: ScientificAxisDescriptor,
  length: number,
  factor: number,
): ScientificAxisDescriptor {
  const { coordinates: from } = axis
  const middle = <T>(values: readonly T[]) =>
    values.filter(
      (_, i) => i % factor === factor >> 1 || (i === values.length - 1 && i % factor < factor >> 1),
    )
  let coordinates: ScientificAxisCoordinates
  if (from.type === 'lookup') coordinates = { ...from, values: middle(from.values) }
  else if (from.type === 'labels') coordinates = { ...from, values: middle(from.values) }
  else {
    const { origin, step } = from.type === 'linear' ? from : { origin: 0, step: 1 }
    coordinates = {
      type: 'linear',
      origin: origin + ((factor - 1) * step) / 2,
      step: step * factor,
    }
  }
  return movedAxis(axis, length, coordinates)
}

/** Where the pixels of a copy lie when each of them covers `factor` pixels a side. */
export function widerLayout(
  layout: Layout,
  { width, height }: { readonly width: number; readonly height: number },
  factor: number,
): Layout {
  const { x, y, scaleX, scaleY, factorX, factorY, axes } = layout
  return {
    ...layout,
    x: x / factor,
    y: y / factor,
    scaleX: scaleX * factor,
    scaleY: scaleY * factor,
    factorX: factorX * factor,
    factorY: factorY * factor,
    axes: [widerAxis(axes[0], width, factor), widerAxis(axes[1], height, factor)],
  }
}

const context: Context = { step: 0, block: 'half', images: new Map() }

/** The image of a step at half its size. Missing samples are left out of the averages. */
export function halved(step: Step): Step {
  const {
    image,
    components,
    layout,
    earlier: _earlier,
    planes: _planes,
    ...rest
  } = withoutObjects(step)
  const { channels, kind, place } = image
  const size = { width: halfOf(image.width), height: halfOf(image.height) }
  const markers = components.map(({ missing }) => missing)
  return {
    ...rest,
    ...windowOf(step),
    components: kind === 'mask' ? components.map((c) => ({ ...c, missing: [] })) : components,
    layout: widerLayout(layout, size, 2),
    ...(kind === 'mask' ? { ranges: [[0, 1]] } : {}),
    image: ownImage(context, {
      ...size,
      key: `${image.key}/half`,
      channels,
      kind,
      type: halfType(image),
      ...(kind === 'mask'
        ? { missing: [Number.NaN] }
        : image.missing
          ? { missing: image.missing }
          : {}),
      place: { ...place, stepX: 2 * place.stepX, stepY: 2 * place.stepY },
      keep: true,
      inputs: [image],
      values: [],
      needs: (area) => twice(image, area),
      compute(_area, [tile]) {
        if (!tile) throw invalidInput('A smaller copy needs an image')
        return halve(image, markers, tile)
      },
    }),
  }
}
