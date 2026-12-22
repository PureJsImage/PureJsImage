import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { northFirst, turned, withEarlier } from '../shared/turn.ts'
import { type Context, type Step, stepKey } from '../step.ts'

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const flipX = values.direction === 'horizontal'
  return withEarlier(context, input, (context, step) =>
    turned(context, northFirst(context, step), stepKey(step, context, values), {
      swap: false,
      flipX,
      flipY: !flipX,
    }),
  )
}
