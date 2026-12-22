import { blankTile } from '../../engine/tile.ts'
import type { Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import type { ScientificPalette } from '../../scientific/palettes.ts'
import { shared } from '../shared/align.ts'
import { clippedShare } from '../shared/findings.ts'
import { rangeOf } from '../shared/histogram.ts'
import { painter, shownChannels } from '../shared/paint.ts'
import { chosenRange, colored } from '../shared/rgb.ts'
import { northFirst } from '../shared/turn.ts'
import { readWindow, scratch } from '../shared/window.ts'
import {
  type Context,
  colors,
  componentList,
  given,
  kindNames,
  ownImage,
  type Step,
  stepKey,
} from '../step.ts'

/** The colors of the image on top. A pixel that is zero in `marks` is not drawn. */
interface Cover {
  readonly colors: Uint8Array
  readonly marks: Uint8Array
}

/** Draw a mask or numbered objects. Zero is the background. */
function coverMarks(other: Step, color: number) {
  const numbered = other.image.kind === 'labels' ? painter(other) : undefined
  const unused = new Float64Array(0)
  return (tile: Tile): Cover => {
    const { width, height, stride, data } = tile
    const marks = new Uint8Array(width * height)
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0; x < width; x++, i++) if (data[y * stride + x]) marks[i] = 1
    if (numbered) return { colors: numbered(tile, unused), marks }
    const colors = new Uint8Array(3 * marks.length)
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = color >> 16
      colors[i + 1] = (color >> 8) & 255
      colors[i + 2] = color & 255
    }
    return { colors, marks }
  }
}

/** Draw measured values in a palette. A missing sample is not drawn. */
function coverValues({ components }: Step, palette: Uint8Array) {
  const reading = { channel: 0, missing: components[0]?.missing ?? [] }
  const buffer = scratch()
  return (tile: Tile, range: Float64Array): Cover => {
    const [black = 0, white = 1] = range
    const scale = 255 / (white - black)
    const { samples } = readWindow(tile, tile, reading, 0, 0, buffer)
    const colors = new Uint8Array(3 * samples.length)
    const marks = new Uint8Array(samples.length)
    for (let i = 0, to = 0; i < samples.length; i++, to += 3) {
      const value = samples[i] ?? 0
      if (Number.isNaN(value)) continue
      marks[i] = 1
      const from = 3 * Math.max(0, Math.min(255, Math.round((value - black) * scale)))
      colors[to] = palette[from] ?? 0
      colors[to + 1] = palette[from + 1] ?? 0
      colors[to + 2] = palette[from + 2] ?? 0
    }
    return { colors, marks }
  }
}

/** Draw another image over this one, partly transparent. */
export async function connect(
  whole: Step,
  values: OperationJsonObject,
  context: Context,
): Promise<Step> {
  const found = context.others?.get('with')
  if (!found) throw invalidInput('Set "with" to an image.')
  const { kind } = found.image
  if (kind === 'color')
    throw invalidInput(
      '"with" holds colors. Draw a mask, numbered objects or measured values, or use montage to put two pictures side by side.',
    )
  const { color, palette, range: wanted } = values
  const wrong =
    kind === 'values'
      ? color !== undefined && '"color" is for a mask'
      : (palette ?? wanted) !== undefined
        ? '"palette" and "range" are for measured values'
        : kind === 'labels' && color !== undefined && '"color" is for a mask'
  if (wrong) throw invalidInput(`${wrong}, and "with" holds ${kindNames[kind]}. Leave it out.`)
  if (kind === 'values' && colors(found).length !== 1)
    throw invalidInput(
      `"with" has several values per pixel: ${componentList(found.components)}. Use component on it first.`,
    )

  const [input, other] = shared(context, whole, found, 'with')
  const chosen = kind === 'values' ? chosenRange(context, other, ['range'], wanted) : undefined
  const cover = chosen
    ? coverValues(
        other,
        (await import('../../scientific/palettes.ts')).scientificPaletteTable(paletteOf(palette)),
      )
    : coverMarks(other, Number.parseInt(String(color ?? '#ff00ff').slice(1), 16))
  const opacity = Number(values.opacity)
  const channels = shownChannels(input)
  const paint = painter(input)
  const [green, blue] = channels === 1 ? [0, 0] : [1, 2]
  const image = ownImage(context, {
    key: stepKey(input, context, values),
    width: input.image.width,
    height: input.image.height,
    place: input.image.place,
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    inputs: [input.image, other.image],
    values: [rangeOf(context, input), ...(chosen ? [chosen.range] : [])],
    scratch: 24,
    needs: (area) => area,
    compute(area, [below, above], [levels, range]) {
      if (!below || !above) throw invalidInput('overlay needs two images')
      const shown = paint(below, given(levels, Float64Array))
      const { colors, marks } = cover(above, chosen ? given(range, Float64Array) : shownRange)
      const output = blankTile({ channels: 3, type: 'uint8' }, area)
      const { data } = output
      for (let i = 0, from = 0, to = 0; i < marks.length; i++, from += channels, to += 3) {
        const share = marks[i] ? opacity : 0
        // Transparent pixels of the picture lie on black.
        const rest = (1 - share) * (channels === 4 ? (shown[from + 3] ?? 0) / 255 : 1)
        data[to] = Math.round((shown[from] ?? 0) * rest + (colors[to] ?? 0) * share)
        data[to + 1] = Math.round((shown[from + green] ?? 0) * rest + (colors[to + 1] ?? 0) * share)
        data[to + 2] = Math.round((shown[from + blue] ?? 0) * rest + (colors[to + 2] ?? 0) * share)
      }
      return output
    },
  })
  const step = northFirst(
    context,
    colored(whole.table ? { ...input, table: whole.table } : input, image),
  )
  if (!chosen) return step
  return {
    ...step,
    automatic: [...input.automatic, ...chosen.automatic],
    counted: [
      ...(input.counted ?? []),
      {
        step: context.step,
        value: clippedShare(context, 'the palette', other, chosen.range),
      },
    ],
  }
}

const shownRange = new Float64Array(0)

const paletteOf = (value: OperationJsonObject[string] | undefined): ScientificPalette =>
  value === 'grayscale' || value === 'magma' || value === 'inferno' || value === 'plasma'
    ? value
    : 'viridis'
