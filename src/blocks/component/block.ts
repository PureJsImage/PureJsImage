import type { BlockDefinition } from '../block.ts'

export const component = {
  purpose:
    'Keep one value of each pixel, such as the red of a color or the real part of a complex number. Its samples do not change, and missing samples stay missing.',
  parameters: {
    index: {
      type: 'integer',
      minimum: 0,
      description: 'Counts from 0. inspect lists the components in this order.',
    },
  },
  accepts: ['color', 'values'],
  gives: 'values',
  otherNames: ['band', 'extractChannel', 'splitChannels', 'selectChannel'],
  example: [{ component: { index: 0 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
