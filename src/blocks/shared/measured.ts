import type { EngineImage } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { gray } from '../gray/kernel.ts'
import {
  type Advice,
  type Component,
  type Context,
  componentList,
  isWide,
  type Range,
  type Step,
} from '../step.ts'
import type { Reading } from './window.ts'

/** The one value per pixel that a step works on. */
export interface Measured extends Reading {
  /** The input, with a note about what was chosen. */
  readonly step: Step
  readonly image: EngineImage
  readonly component: Component
  readonly range?: Range
}

const grayAdvice = ({ step, block }: Context): Advice => ({
  kind: 'gray',
  text: `Step ${step} (${block}) read the colors as gray. Set "component" to use red (0), green (1) or blue (2).`,
})

/** Use the original scale and offset before arithmetic. Exports can keep the compact type. */
export const preciseValues = (step: Step): Step =>
  step.image.precise ? { ...step, image: step.image.precise } : step

/** Choose the value that a step works on. Colors give gray unless the step names a component. */
export function measured(input: Step, values: OperationJsonObject, context: Context): Measured {
  const { image, components } = input
  const chosen = values.component === undefined ? undefined : Number(values.component)
  const known = chosen === undefined ? undefined : components[chosen]
  if (chosen !== undefined && !known)
    throw invalidInput(
      `There is no component ${chosen}. Choose one of: ${componentList(components)}.`,
    )
  const color = image.kind === 'color' && chosen === undefined
  const step = color ? gray(input, context) : input
  const single = step.components.length - Number(step.components.at(-1)?.kind === 'alpha') === 1
  if (chosen === undefined && !single)
    throw invalidInput(
      `This image has ${components.length} values per pixel and is not a plain color picture. Set "component" to one of: ${componentList(components)}.`,
    )
  const channel = chosen ?? 0
  const component = step.components[channel]
  if (!component) throw invalidInput('This image has no components')
  const notes: string[] = []
  if (known && components.length > 1)
    notes.push(`Step ${context.step} (${context.block}) read component ${channel}, ${known.id}.`)
  const range = step.ranges?.[channel]
  return {
    step: {
      ...step,
      notes: [...step.notes, ...notes],
      ...(color ? { advice: [...(step.advice ?? []), grayAdvice(context)] } : {}),
    },
    image: known && image.associated ? image.associated : (step.image.precise ?? step.image),
    channel,
    missing: component.missing,
    component,
    ...(range ? { range } : {}),
  }
}

/** Kernels calculate in float64. Say so when that can lose digits. */
export const digitsNote = ({ type }: EngineImage, { step, block }: Context) =>
  isWide(type)
    ? [
        `Step ${step} (${block}) calculates in float64. Whole numbers above 9,007,199,254,740,992 lose their last digits.`,
      ]
    : type.startsWith('float') && ['objects', 'project', 'resize', 'blur'].includes(block)
      ? [
          `Step ${step} (${block}) calculates in float64. If large positive and negative samples cancel, the result can lose digits. Check it against the source samples.`,
        ]
      : []
