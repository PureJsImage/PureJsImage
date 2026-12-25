import type { EngineImage, EngineValue } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonValue } from '../../operations/descriptor.ts'
import { isObject } from '../other.ts'
import {
  type Automatic,
  type Context,
  derived,
  given,
  type Range,
  type Step,
  withoutObjects,
  withoutWindow,
} from '../step.ts'
import { rangeOf } from './histogram.ts'

export interface ChosenRange {
  /** Black and white. */
  readonly range: EngineValue<Float64Array>
  /** The ends that were measured. A saved program holds them as numbers. */
  readonly automatic: readonly Automatic[]
}

/**
 * Which values of an image are drawn as black and white. An end that the program leaves out is that
 * of the type, or percentile 1 or 99 of measured values. `path` leads to the range in the step.
 */
export function chosenRange(
  context: Context,
  step: Step,
  path: readonly string[],
  wanted?: OperationJsonValue,
): ChosenRange {
  const { min, max } = isObject(wanted) ? wanted : {}
  const fixed = typeof min === 'number' && typeof max === 'number'
  const range = derived(
    context,
    `${step.image.key}:range ${min} to ${max}`,
    fixed ? [] : [rangeOf(context, withoutWindow(step))],
    ([made]) => {
      const [low = 0, high = 0] = fixed ? [min, max] : given(made, Float64Array)
      const [black, white] = [Number(min ?? low), Number(max ?? high)]
      if (black < white) return Float64Array.of(black, white)
      throw invalidInput(
        `"${path.join('.')}" goes from ${black} to ${white}. Set "min" to less than "max".`,
      )
    },
  )
  const automatic = (['min', 'max'] as const).flatMap((end, i): readonly Automatic[] => {
    if (step.ranges || (end === 'min' ? min : max) !== undefined) return []
    const key = `${range.key} ${end}`
    const value = derived(context, key, [range], ([made]) => given(made, Float64Array)[i] ?? 0)
    return [{ step: context.step, parameter: [...path, end], value }]
  })
  return { range, automatic }
}

const byte: Range = [0, 255]

/** A step whose picture has 8-bit colors and the positions of `input`. Its table stays. */
export function colored(input: Step, image: EngineImage): Step {
  const { ranges: _ranges, ...rest } = withoutObjects(input)
  const { table } = input
  return {
    ...rest,
    image,
    components: (['red', 'green', 'blue'] as const).map((kind) => ({
      id: kind,
      kind,
      missing: [],
    })),
    ranges: [byte, byte, byte],
    ...(table ? { table } : {}),
  }
}
