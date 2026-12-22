import type { OperationJsonObject } from '../../operations/descriptor.ts'
import type { Context, Step } from '../step.ts'
import { annotate } from './annotate.ts'

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  return annotate(input, values, context, String(values.text), 0)
}
