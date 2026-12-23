import type { Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { measured } from '../shared/measured.ts'
import { type Context, oneComponent, ownImage, type Step, stepKey } from '../step.ts'

/** One component of each pixel, packed. */
export function pick({ data, width, height, stride, channels, x, y }: Tile, channel: number): Tile {
  const samples = data.slice(0, width * height)
  const output: { [index: number]: number | bigint } = samples
  for (let row = 0, to = 0; row < height; row++)
    for (let at = row * stride + channel, i = 0; i < width; i++, at += channels, to++)
      output[to] = data[at] ?? 0
  return { x, y, width, height, channels: 1, stride: width, data: samples }
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { image, channel, component, range, step } = measured(
    input,
    { component: values.index ?? 0 },
    context,
  )
  if (step.components.length === 1) return input
  const { width, height, place, type } = image
  const missing = component.missing.map(Number)
  const made = ownImage(context, {
    key: stepKey(input, context, values),
    width,
    height,
    place,
    type,
    channels: 1,
    kind: 'values',
    ...(missing.length ? { missing } : {}),
    keep: false,
    inputs: [image],
    values: [],
    needs: (area) => area,
    compute(_area, [tile]) {
      if (!tile) throw invalidInput('component needs an image')
      return pick(tile, channel)
    },
  })
  return oneComponent(input, made, component, range)
}
