import { SeenRows } from '../../convert/rows.ts'
import type { EngineValue, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { PixelBlock } from '../../pixel.ts'
import type { OutputOptions } from '../../programs/types.ts'
import { swapSampleBytes } from '../../sample-bytes.ts'
import { rangeOf } from '../shared/histogram.ts'
import { onlyDown } from '../shared/north-up.ts'
import { type Painted, painter, shownChannels } from '../shared/paint.ts'
import { northFirst } from '../shared/turn.ts'
import { type Context, given, ownValue, type Range, type Step, withoutWindow } from '../step.ts'

export interface LookOptions extends Pick<OutputOptions, 'range' | 'palette' | 'background'> {
  /** Keep the 16 bits of colors that have them. Only for formats that can hold them. */
  readonly deep?: boolean
}

const formats = { 1: 'gray8', 3: 'rgb8', 4: 'rgba8' } as const
const deepFormats = { 1: 'gray16', 3: 'rgb16', 4: 'rgba16' } as const

/** How a step becomes a picture. Decided before the first tile. */
export interface Drawing {
  /** The step to read. A map is turned so that its northern row comes first. */
  readonly step: Step
  readonly turned: boolean
  /** The rows arrive from south to north, because the file can only be read in that order. */
  readonly backwards: boolean
  readonly format: (typeof formats | typeof deepFormats)[1 | 3 | 4]
  readonly hasAlpha: boolean
  /** Bytes of one row. */
  readonly stride: number
  /** Black and white of each component. */
  readonly range: EngineValue<Float64Array>
  /** Black and white were chosen or measured, so the report names them. */
  readonly ranged: boolean
  /** Turn a tile into bytes of `format`. */
  paint(tile: Tile, levels: Float64Array, counts: Painted): Uint8Array
}

const deepRange = ([black, white]: Range) => black === 0 && white >= 255 && white <= 65535

function deepBytes({ data, width, height, stride, channels }: Tile, levels: Float64Array) {
  const row = width * channels
  const samples = new Uint16Array(row * height)
  for (let y = 0; y < height; y++)
    samples.set(data.subarray(y * stride, y * stride + row) as Uint16Array, y * row)
  for (let c = 0; c < channels; c++) {
    const white = levels[2 * c + 1] ?? 65535
    if (white === 65535) continue
    const factor = 65535 / white
    for (let i = c; i < samples.length; i += channels)
      samples[i] = Math.min(65535, Math.round((samples[i] ?? 0) * factor))
  }
  const bytes = new Uint8Array(samples.buffer)
  swapSampleBytes(bytes, 2)
  return bytes
}

export async function drawingOf(
  context: Context,
  input: Step,
  { range, palette, background, deep }: LookOptions,
): Promise<Drawing> {
  const { kind } = input.image
  const colored = palette !== undefined && palette !== 'grayscale'
  if (kind === 'labels' && (range || colored))
    throw invalidInput(
      'Numbered objects have colors of their own. Leave out "range" and "palette", or draw the objects with outline.',
    )
  if (kind === 'color' && colored)
    throw invalidInput(
      'A palette needs one value for each pixel, and this image has colors. Add gray or component before it.',
    )
  const turned = input.southFirst === true
  const backwards = turned && onlyDown(input.image)
  const upright = turned && !backwards ? northFirst(context, input) : input
  const step = range ? withoutWindow(upright) : upright
  const { image, components, ranges } = step
  const look = {
    ...(colored
      ? {
          palette: (await import('../../scientific/palettes.ts')).scientificPaletteTable(palette),
        }
      : {}),
    ...(background ? { background } : {}),
  }
  const channels = shownChannels(step, look)
  const wide =
    deep === true &&
    kind === 'color' &&
    image.type === 'uint16' &&
    !range &&
    ranges?.every(deepRange) === true &&
    components.every(({ missing }) => !missing.length)
  const paint = painter(step, look, range === 'auto' ? step.grayContent : undefined)
  return {
    step,
    turned,
    backwards,
    format: (wide ? deepFormats : formats)[channels],
    hasAlpha: channels === 4,
    stride: image.width * channels * (wide ? 2 : 1),
    range: rangeOf(context, step, range),
    ranged: kind !== 'labels' && (range !== undefined || !ranges),
    paint: wide ? deepBytes : paint,
  }
}

/**
 * Rows of a picture, from the tiles of one pass. With all rows in memory, `data` is the picture.
 * With fewer, each row of tiles is a block of its own.
 */
export class Painting {
  readonly painted: Painted = { present: 0, missing: 0, clipped: 0 }
  readonly seen: SeenRows
  /** Black and white in the unit of the samples. */
  readonly range: Range | undefined
  /** The option that gives this picture again. A curve of the file is more than two numbers. */
  readonly chosen: Pick<OutputOptions, 'range'>
  data: Uint8Array
  readonly #drawing: Drawing
  readonly #levels: Float64Array
  readonly #rows: number

  constructor(drawing: Drawing, levels: Float64Array, rows: number) {
    const { step, format, stride, ranged } = drawing
    const { width, height } = step.image
    this.#drawing = drawing
    this.#levels = levels
    this.#rows = rows
    this.range = ranged ? [levels[0] ?? 0, levels[1] ?? 1] : undefined
    this.chosen = this.range && !step.window?.curve ? { range: this.range } : {}
    this.seen = new SeenRows({ width, height, pixelFormat: format }, false)
    this.data = new Uint8Array(rows * stride)
  }

  #samples?: Uint16Array

  /** The completed rows for fromRaw. Change the byte order only once across encoding trials. */
  samples() {
    if (!this.#drawing.format.endsWith('16')) return this.data
    if (!this.#samples) {
      const { data } = this
      swapSampleBytes(data, 2)
      this.#samples = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2)
    }
    return this.#samples
  }

  /** Gives the rows when the last tile of them has arrived. */
  add(tile: Tile): PixelBlock | undefined {
    const { step, stride, format, backwards, paint } = this.#drawing
    const { width, height } = step.image
    const { x, y, width: columns, height: count } = tile
    const bytes = paint(tile, this.#levels, this.painted)
    const row = bytes.length / count
    const pixel = stride / width
    const all = this.#rows === height
    const top = backwards ? height - y - count : y
    const { data } = this
    for (let i = 0; i < count; i++) {
      const line = (all ? top : 0) + (backwards ? count - 1 - i : i)
      data.set(bytes.subarray(i * row, (i + 1) * row), line * stride + x * pixel)
    }
    if (x + columns < width) return
    const block = {
      x: 0,
      y: top,
      width,
      height: count,
      stride,
      format,
      data: all ? data.subarray(top * stride, (top + count) * stride) : data,
    }
    this.seen.add(block)
    // An encoder may keep the last rows that it received.
    if (!all) this.data = new Uint8Array(this.#rows * stride)
    return block
  }
}

/** A complete picture in memory. */
export class Picture {
  readonly width: number
  readonly height: number
  readonly drawing: Drawing
  readonly painting: Painting
  constructor(drawing: Drawing, painting: Painting) {
    this.width = drawing.step.image.width
    this.height = drawing.step.image.height
    this.drawing = drawing
    this.painting = painting
  }
}

/** Draw a step into memory, to encode it more than once. */
export async function pictureOf(
  context: Context,
  step: Step,
  look: LookOptions,
): Promise<EngineValue<Picture>> {
  const drawing = await drawingOf(context, step, look)
  const { image } = drawing.step
  const bytes = drawing.stride * image.height
  return ownValue(context, {
    key: `${image.key}:picture ${JSON.stringify(look)}`,
    name: 'picture',
    needs: [drawing.range],
    image,
    block: 256,
    bytes,
    begin([range]) {
      const painting = new Painting(drawing, given(range, Float64Array), image.height)
      return {
        add(tile) {
          painting.add(tile)
        },
        finish: () => new Picture(drawing, painting),
      }
    },
  })
}
