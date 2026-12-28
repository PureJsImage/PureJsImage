import type { Area, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject, OperationJsonValue } from '../../operations/descriptor.ts'
import type { Rule } from '../shared/levels.ts'
import { digitsNote, measured } from '../shared/measured.ts'
import { type Reading, readWindow, scratch } from '../shared/window.ts'
import {
  type Automatic,
  type Context,
  isWide,
  oneComponent,
  pixelImage,
  type Step,
  stepKey,
} from '../step.ts'

type Buffer = ReturnType<typeof scratch>
type Marks = { [index: number]: number }

/** The same as `mark` for bytes that are all present, which need no copy. */
function markBytes(
  data: Uint8Array,
  { x: left, y: top, channels, stride }: Tile,
  { x, y, width, height }: Area,
  channel: number,
  above: number,
  below: number,
  output: Marks,
) {
  const start = (y - top) * stride + (x - left) * channels + channel
  for (let row = 0, i = 0; row < height; row++)
    for (let at = start + row * stride, end = i + width; i < end; at += channels, i++) {
      const value = data[at] ?? 0
      output[i] = value > above && value < below ? 1 : 0
    }
}

/** Mark samples strictly between two levels. A missing sample is never marked. */
export function mark(
  tile: Tile,
  area: Area,
  reading: Reading,
  above: number,
  below: number,
  output: Marks,
  buffer: Buffer,
) {
  const { data } = tile
  if (data instanceof Uint8Array && !reading.missing.length) {
    markBytes(data, tile, area, reading.channel, above, below, output)
    return
  }
  const { samples } = readWindow(tile, area, reading, 0, 0, buffer)
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i] ?? 0
    output[i] = value > above && value < below ? 1 : 0
  }
}

/** The same for 64-bit whole numbers, which are compared without rounding. */
export function markWide(
  { data, channels, stride }: Tile,
  { width, height }: Area,
  { channel, missing }: Reading,
  above: number | bigint,
  below: number | bigint,
  output: Marks,
) {
  for (let row = 0, i = 0; row < height; row++)
    for (let x = 0, at = row * stride + channel; x < width; x++, at += channels, i++) {
      const sample = data[at] ?? 0
      output[i] = sample > above && sample < below && !missing.includes(sample) ? 1 : 0
    }
}

function ruleOf(value: OperationJsonValue): Rule {
  if (value === 'otsu' || value === 'li' || value === 'triangle') return value
  if (typeof value === 'object' && value !== null && 'deviations' in value)
    return { deviations: Number(value.deviations) }
  throw invalidInput('This threshold has no such rule')
}

const sides = ['above', 'below'] as const

export async function connect(
  input: Step,
  values: OperationJsonObject,
  context: Context,
): Promise<Step> {
  const chosen = measured(input, values, context)
  if (values.below === 'local') return (await import('./local.ts')).local(chosen, values, context)
  const { image, channel, missing } = chosen
  const automatic: Automatic[] = []
  for (const parameter of sides) {
    const wanted = values[parameter]
    if (wanted === undefined || typeof wanted === 'number') continue
    const { levelOf } = await import('../shared/levels.ts')
    const value = levelOf(context, chosen, ruleOf(wanted), parameter === 'below')
    automatic.push({ step: context.step, parameter, value })
  }
  const levels = (found: readonly unknown[]) => {
    const number = (parameter: 'above' | 'below', open: number) => {
      const index = automatic.findIndex((item) => item.parameter === parameter)
      const value = (index < 0 ? values[parameter] : found[index]) ?? open
      return typeof value === 'bigint' ? value : Number(value)
    }
    const above = number('above', Number.NEGATIVE_INFINITY)
    const below = number('below', Number.POSITIVE_INFINITY)
    if (above >= below)
      throw invalidInput(
        `"above" is ${above} and "below" is ${below}, so no value lies between them.`,
      )
    return [above, below] as const
  }
  if (!automatic.length) levels([])
  const reading = { channel, missing }
  const wide = isWide(image.type)
  const buffer = scratch()
  const mask = pixelImage(
    context,
    image,
    {
      key: stepKey(input, context, values),
      type: 'uint8',
      kind: 'mask',
      values: automatic.map(({ value }) => value),
      scratch: wide ? 0 : 8,
    },
    (tile, area, output, found) => {
      const [above, below] = levels(found)
      if (wide) markWide(tile, area, reading, above, below, output)
      else mark(tile, area, reading, Number(above), Number(below), output, buffer)
    },
  )
  const component = { id: 'mask', kind: 'scalar', missing: [] } as const
  const step = oneComponent(chosen.step, mask, component, [0, 1])
  const notes = automatic.length ? [...step.notes, ...digitsNote(image, context)] : step.notes
  // A mask has no more precision to lose, whatever the file stores.
  return { ...step, notes, stored: 'uint8', automatic: [...step.automatic, ...automatic] }
}
