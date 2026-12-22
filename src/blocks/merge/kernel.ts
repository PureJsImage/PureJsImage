import { blankTile } from '../../engine/tile.ts'
import type { EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { isObject } from '../other.ts'
import { sharedAll } from '../shared/align.ts'
import { clippedShare } from '../shared/findings.ts'
import { chosenRange, colored } from '../shared/rgb.ts'
import { northFirst } from '../shared/turn.ts'
import { readWindow, scratch } from '../shared/window.ts'
import { type Context, colors, given, kindNames, ownImage, type Step, stepKey } from '../step.ts'

/** Which of red, green and blue light each color is. */
const light: Readonly<Record<string, readonly [number, number, number]>> = {
  red: [1, 0, 0],
  green: [0, 1, 0],
  blue: [0, 0, 1],
  cyan: [0, 1, 1],
  magenta: [1, 0, 1],
  yellow: [1, 1, 0],
  gray: [1, 1, 1],
}

/** Add images as light of one color each. */
export function connect(whole: Step, values: OperationJsonObject, context: Context): Step {
  const named = [...(context.others ?? [])]
  if (!named.some(([, { image }]) => image.key === whole.image.key))
    throw invalidInput(
      'No color uses the image before this step, so that image would be lost. Give the step before it a name, and set a color to that name. Without a step before it, set a color to "source".',
    )
  for (const [id, step] of named) {
    const { kind } = step.image
    if (kind === 'labels' || colors(step).length !== 1)
      throw invalidInput(
        `"${id}" needs one value per pixel, and that image holds ${kindNames[kind]}${kind === 'labels' ? '' : ` with ${colors(step).length} values per pixel`}. Use gray or component on it first.`,
      )
  }
  const ranges = isObject(values.ranges) ? values.ranges : {}
  const unused = Object.keys(ranges).find((id) => !context.others?.has(id))
  if (unused)
    throw invalidInput(`"ranges" has a range for "${unused}", which has no image in this step.`)

  const { input, others } = sharedAll(context, whole)
  const channels = [...others].map(([id, step]) => ({
    id,
    step,
    ...chosenRange(context, step, ['ranges', id], ranges[id]),
    light: light[id] ?? [1, 1, 1],
    missing: step.components[0]?.missing ?? [],
    buffer: scratch(),
  }))
  const levels: readonly EngineValue<Float64Array>[] = channels.map(({ range }) => range)
  const { width, height, place } = input.image
  const sums = scratch()
  const image = ownImage(context, {
    key: stepKey(input, context, values),
    width,
    height,
    place,
    channels: 3,
    type: 'uint8',
    kind: 'color',
    keep: false,
    inputs: channels.map(({ step }) => step.image),
    values: levels,
    scratch: 32,
    needs: (area) => area,
    compute(area, tiles, found) {
      const sum = sums(area.width * area.height * 3)
      sum.fill(0)
      for (let c = 0; c < channels.length; c++) {
        const channel = channels[c]
        const tile = tiles[c]
        if (!channel || !tile) throw invalidInput('merge needs all of its images')
        const [black = 0, white = 1] = given(found[c], Float64Array)
        const scale = 255 / (white - black)
        const [red, green, blue] = channel.light
        const reading = { channel: 0, missing: channel.missing }
        const { samples } = readWindow(tile, area, reading, 0, 0, channel.buffer)
        for (let i = 0, to = 0; i < samples.length; i++, to += 3) {
          const value = ((samples[i] ?? 0) - black) * scale
          // A missing sample is NaN, which is not above zero.
          if (!(value > 0)) continue
          const shown = value > 255 ? 255 : value
          sum[to] = (sum[to] ?? 0) + shown * red
          sum[to + 1] = (sum[to + 1] ?? 0) + shown * green
          sum[to + 2] = (sum[to + 2] ?? 0) + shown * blue
        }
      }
      const output = blankTile({ channels: 3, type: 'uint8' }, area)
      const { data } = output
      for (let i = 0; i < sum.length; i++) data[i] = Math.min(255, Math.round(sum[i] ?? 0))
      return output
    },
  })
  return {
    // A cut to the shared part drops the table, and its rows still name places in the source.
    ...northFirst(context, colored(whole.table ? { ...input, table: whole.table } : input, image)),
    automatic: [...input.automatic, ...channels.flatMap(({ automatic }) => automatic)],
    counted: [
      ...(input.counted ?? []),
      ...channels.map(({ id, step, range }) => ({
        step: context.step,
        value: clippedShare(context, id, step, range),
      })),
    ],
  }
}
