import { blankTile, part as cut } from '../../engine/tile.ts'
import type { Area, EngineImage, EngineValue, ImageKind, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { Matrix } from '../../locate/fit.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import { type Component, type Context, given, isWide, ownImage, type Range } from '../step.ts'
import { Alignment, outside } from './align.ts'
import { exactDifferences, type Pair } from './difference.ts'
import { type Filter, ignored } from './filter.ts'
import type { Noise } from './noise.ts'

/** White pixels between the images. */
const gap = 8

/**
 * Three images of one size, next to each other or below each other, whichever shows more. A
 * picture that is written with its last row at the top starts with the lowest image.
 */
export function layoutOf(width: number, height: number, size: number, lastRowOnTop = false) {
  const factorFor = (across: number, down: number) => {
    const room = (count: number) => Math.max(1, Math.floor((size - (count - 1) * gap) / count))
    return Math.max(Math.ceil(width / room(across)), Math.ceil(height / room(down)))
  }
  const beside = factorFor(3, 1)
  const below = factorFor(1, 3)
  const factor = Math.min(beside, below)
  const stacked = below < beside
  const wide = Math.ceil(width / factor)
  const tall = Math.ceil(height / factor)
  return {
    factor,
    wide,
    tall,
    stepX: stacked ? 0 : wide + gap,
    stepY: stacked ? (tall + gap) * (lastRowOnTop ? -1 : 1) : 0,
    /** The top row of the first image. */
    top: stacked && lastRowOnTop ? 2 * (tall + gap) : 0,
    width: stacked ? wide : 3 * wide + 2 * gap,
    height: stacked ? 3 * tall + 2 * gap : tall,
  }
}
type Panels = ReturnType<typeof layoutOf>

/** The part of a picture tile that lies in one of the three images, from the corner of the image. */
function inPanel(
  { stepX, stepY, top: start, wide, tall }: Panels,
  area: Area,
  panel: number,
): Area | undefined {
  const left = Math.max(0, area.x - panel * stepX)
  const top = Math.max(0, area.y - start - panel * stepY)
  const right = Math.min(wide, area.x + area.width - panel * stepX)
  const bottom = Math.min(tall, area.y + area.height - start - panel * stepY)
  return right > left && bottom > top
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : undefined
}

/** What a sample of an image needs to be drawn. */
export interface Drawn {
  readonly gray: Component | undefined
  readonly image: EngineImage
  /** One for gray, three for colors. */
  readonly readings: readonly Reading[]
}

/** The size of a difference that gets the full color. */
export class Scale {
  readonly range: Range
  readonly full: number
  readonly noise: Noise | undefined
  constructor(range: Range, full: number, noise?: Noise) {
    this.noise = noise
    this.range = range
    this.full = full
  }
}

type Buffer = ReturnType<typeof scratch>

/** Means of `factor` x `factor` samples as display bytes. Missing samples are left out, and black. */
function shrink(
  samples: Float64Array,
  { x, y, width, height }: Area,
  part: Area,
  factor: number,
  [low, high]: Range,
  gray: Component | undefined,
  output: Float64Array,
) {
  const curve = gray?.grayCurve
  const last = curve ? curve.length - 1 : 255
  const black = gray?.whiteIsZero ? high : low
  const scale = last / (gray?.whiteIsZero ? low - high : high - low)
  for (let row = 0, to = 0; row < part.height; row++)
    for (let column = 0; column < part.width; column++, to++) {
      const left = (part.x + column) * factor - x
      const top = (part.y + row) * factor - y
      const right = Math.min(width, left + factor)
      const bottom = Math.min(height, top + factor)
      let sum = 0
      let count = 0
      for (let v = top; v < bottom; v++)
        for (let u = left, i = v * width + left; u < right; u++, i++) {
          const sample = samples[i] ?? 0
          if (Number.isNaN(sample)) continue
          sum += sample
          count++
        }
      const value = count ? Math.max(0, Math.min(last, (sum / count - black) * scale)) : 0
      output[to] = curve?.[Math.round(value)] ?? value
    }
}

/**
 * The largest difference among `factor` x `factor` samples, so that one changed pixel stays
 * visible. Infinite when only one image has a sample.
 */
function strongest(
  a: Float64Array,
  b: Float64Array,
  { x, y, width, height }: Area,
  part: Area,
  factor: number,
  output: Float64Array,
  filter: Filter,
  m: Matrix | undefined,
  source: EngineImage,
  noise: Noise | undefined,
  color: number | undefined,
) {
  // The other lamp or paper is not a change.
  const light = color === undefined ? undefined : noise?.scans?.light
  const tint = light?.tint[color ?? 0] ?? 0
  const least = Math.max(filter.tolerance, light?.rest ?? 0)
  for (let row = 0, to = 0; row < part.height; row++)
    for (let column = 0; column < part.width; column++, to++) {
      const left = (part.x + column) * factor - x
      const top = (part.y + row) * factor - y
      const right = Math.min(width, left + factor)
      const bottom = Math.min(height, top + factor)
      let most = output[to] ?? 0
      for (let v = top; v < bottom; v++)
        for (let u = left, i = v * width + left; u < right; u++, i++) {
          if (
            noise &&
            !noise.keep[
              Math.floor((y + v) / noise.size) * noise.across + Math.floor((x + u) / noise.size)
            ]
          )
            continue
          let p = a[i] ?? 0
          const q = b[i] ?? 0
          if (light) {
            const cell =
              Math.floor((y + v) / light.side) * light.across + Math.floor((x + u) / light.side)
            p = p * Number(light.gain[cell]) + Number(light.offset[cell]) + tint
          }
          if (ignored(filter.ignore, x + u, y + v) || (m && outside(m, source, x + u, y + v)))
            continue
          const apart = p - q
          if (Math.abs(apart) <= least) continue
          if (Number.isNaN(apart)) {
            if (!(Number.isNaN(p) && Number.isNaN(q))) most = Number.POSITIVE_INFINITY
          } else if (Math.abs(apart) > Math.abs(most)) most = apart
        }
      output[to] = most
    }
}

const red = [214, 39, 40] as const
const blue = [31, 86, 180] as const
const yellow = [230, 170, 0] as const

/**
 * Equal pixels are a pale gray of this image. Where it is higher or has other colors, the
 * difference is red, and where it is lower, blue. Yellow means that one image has no sample.
 */
function mark(
  gray: Float64Array,
  apart: Float64Array,
  full: number,
  signed: boolean,
  faintest: number,
  output: Uint8Array,
  start: number,
  row: number,
  width: number,
) {
  for (let i = 0; i < gray.length; i++) {
    const at = start + Math.floor(i / width) * row + (i % width) * 3
    const base = 255 - (255 - (gray[i] ?? 0)) * 0.25
    const value = apart[i] ?? 0
    const missing = value === Number.POSITIVE_INFINITY
    const color = missing ? yellow : signed && value < 0 ? blue : red
    const strength = missing
      ? 1
      : value
        ? faintest + (1 - faintest) * Math.min(1, Math.abs(value) / full)
        : 0
    output[at] = Math.round(base + (color[0] - base) * strength)
    output[at + 1] = Math.round(base + (color[1] - base) * strength)
    output[at + 2] = Math.round(base + (color[2] - base) * strength)
  }
}

/** The other image, this one, and the difference as one color picture. */
export function pictureOf(
  context: Context,
  key: string,
  a: Drawn,
  b: Drawn,
  pair: Pair,
  panels: Panels,
  scale: EngineValue<Scale>,
  filter: Filter,
  fit: EngineValue<Alignment> | undefined,
  other: EngineImage,
): EngineImage {
  const { factor, width, height } = panels
  const full = a.image
  const buffers = {
    a: scratch(),
    b: scratch(),
    small: scratch(),
    apart: scratch(),
    gray: scratch(),
  }
  const kind: ImageKind = full.kind
  const wide = isWide(a.image.type) || isWide(b.image.type)
  const drawn = [b, a, a]
  /** Pixels of the images under a part of a panel. */
  const under = ({ x, y, width, height }: Area): Area => {
    const [left, top] = [x * factor, y * factor]
    return {
      x: left,
      y: top,
      width: Math.min(full.width, left + width * factor) - left,
      height: Math.min(full.height, top + height * factor) - top,
    }
  }
  /** Both images are read where the difference is drawn, and one of them elsewhere. */
  const partsOf = (area: Area) => [0, 1, 2].map((panel) => inPanel(panels, area, panel))
  return ownImage(context, {
    key,
    width,
    height,
    place: { space: 'comparison', x: 0, y: 0, stepX: 1, stepY: 1 },
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    scratch: 24,
    inputs: [a.image, b.image],
    values: fit ? [scale, fit] : [scale],
    needs(area, input) {
      const parts = partsOf(area)
        .filter((_, panel) => panel === 1 - input || panel === 2)
        .flatMap((part) => (part ? [under(part)] : []))
      const [first] = parts
      // Nothing of this image is visible here. One pixel of the same rows costs nothing more.
      if (!first)
        return { x: 0, y: Math.min(full.height - 1, area.y * factor), width: 1, height: 1 }
      const left = Math.min(...parts.map(({ x }) => x))
      const top = Math.min(...parts.map(({ y }) => y))
      const right = Math.max(...parts.map(({ x, width }) => x + width))
      const bottom = Math.max(...parts.map(({ y, height }) => y + height))
      return { x: left, y: top, width: right - left, height: bottom - top }
    },
    compute(area, [one, two], [made, aligned]) {
      if (!one || !two) throw invalidInput('compare needs two images')
      const { range, full, noise } = given(made, Scale)
      const output = blankTile({ channels: 3, type: 'uint8' }, area)
      const { data } = output
      if (!(data instanceof Uint8Array)) throw invalidInput('compare draws bytes')
      data.fill(255)
      const row = area.width * 3
      const tiles = [two, one, one]
      for (const [panel, part] of partsOf(area).entries()) {
        const source = drawn[panel]
        const tile = tiles[panel]
        if (!part || !source || !tile) continue
        const pixels = part.width * part.height
        const from = under(part)
        const corner =
          (part.y + panels.top + panel * panels.stepY - area.y) * row +
          (part.x + panel * panels.stepX - area.x) * 3
        const read = (tile: Tile, reading: Reading, buffer: Buffer) => {
          const { samples } = readWindow(cut(tile, from), from, reading, 0, 0, buffer)
          // Two images can give the same object other numbers.
          if (kind === 'labels')
            for (let i = 0; i < samples.length; i++) samples[i] = samples[i] ? 1 : 0
          return samples
        }
        const small = buffers.small(pixels)
        if (panel < 2) {
          for (let c = 0; c < 3; c++) {
            const reading = source.readings[c]
            if (reading)
              shrink(read(tile, reading, buffers.a), from, part, factor, range, source.gray, small)
            for (let i = 0; i < pixels; i++)
              data[corner + Math.floor(i / part.width) * row + (i % part.width) * 3 + c] =
                Math.round(small[i] ?? 0)
          }
          continue
        }
        const gray = buffers.gray(pixels).fill(0)
        const apart = buffers.apart(pixels).fill(0)
        for (let c = 0; c < pair.a.length; c++) {
          const first = pair.a[c]
          const second = pair.b[c]
          const p = first
            ? read(one, first, buffers.a)
            : buffers.a(from.width * from.height).fill(pair.opaque)
          const q = second
            ? read(two, second, buffers.b)
            : buffers.b(from.width * from.height).fill(pair.opaque)
          if (c < pair.colors) {
            shrink(p, from, part, factor, range, a.gray, small)
            for (let i = 0; i < pixels; i++)
              gray[i] = (gray[i] ?? 0) + (small[i] ?? 0) / pair.colors
          }
          if (wide && kind !== 'labels')
            exactDifferences(cut(one, from), cut(two, from), first, second, p, q, 0, from.width)
          strongest(
            p,
            q,
            from,
            part,
            factor,
            apart,
            filter,
            fit ? given(aligned, Alignment).found.matrix : undefined,
            other,
            noise,
            c < pair.colors ? c : undefined,
          )
        }
        // A small change in a picture must be visible. In measured values it is often noise.
        const faintest = kind === 'values' ? 0.05 : 0.35
        mark(gray, apart, full, kind !== 'color', faintest, data, corner, row, part.width)
      }
      return output
    },
  })
}
