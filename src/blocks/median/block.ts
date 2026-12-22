import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

export const median = {
  parameters: {
    radius: {
      type: 'integer',
      minimum: 1,
      maximum: 64,
    },
    component,
  },
  optional: ['component'],
  accepts: everyKind,
  gives: 'values',
  otherNames: ['medianFilter', 'medianBlur', 'despeckle'],
  example: [{ median: { radius: 2 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Replace each sample by the median of the square around it. Removes single wrong pixels and keeps edges sharp. Only samples inside the image that are present count, and an even number of them gives the mean of the middle two. A missing sample stays missing.',
  parameters: {
    radius:
      'Pixels from the middle to the side of the square, at full resolution. 1 gives 3 by 3. Radius 1 is the fastest. Above that, a larger radius takes little longer, except on noisy measured values.',
  },
} as const satisfies BlockText<typeof median>
