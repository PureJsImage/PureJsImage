import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

export const blur = {
  parameters: {
    sigma: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: 64,
    },
    component,
  },
  optional: ['component'],
  accepts: everyKind,
  gives: 'values',
  otherNames: ['gaussian', 'gaussianBlur', 'smooth'],
  example: [{ blur: { sigma: 1 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Smooth one component with a Gaussian that reaches four sigma. The nearest edge pixel repeats outside the image. A missing sample stays missing, and its neighbours use the samples that are present.',
  parameters: { sigma: 'Standard deviation in full-resolution pixels, at every level.' },
} as const satisfies BlockText<typeof blur>
