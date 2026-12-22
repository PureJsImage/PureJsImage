import type { BlockDefinition, BlockText } from '../block.ts'

export const component = {
  parameters: {
    index: {
      type: 'integer',
      minimum: 0,
    },
  },
  accepts: ['color', 'values'],
  gives: 'values',
  otherNames: ['band', 'extractChannel', 'splitChannels', 'selectChannel'],
  example: [{ component: { index: 0 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Keep one value of each pixel, such as the red of a color or the real part of a complex number. Its samples do not change, and missing samples stay missing.',
  parameters: { index: 'Counts from 0. inspect lists the components in this order.' },
} as const satisfies BlockText<typeof component>
