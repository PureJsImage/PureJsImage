import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const flip = {
  parameters: {
    direction: {
      type: 'string',
      enum: ['horizontal', 'vertical'],
    },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['mirror', 'flop', 'fliplr', 'flipud', 'reverse'],
  example: [{ flip: { direction: 'horizontal' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Mirror an image. No sample changes. Positions, axes and tables still refer to the source, so a row of a table still works as a region. A map is turned north up before.',
  parameters: {
    direction:
      '"horizontal" changes left and right, as in a mirror. "vertical" changes top and bottom.',
  },
} as const satisfies BlockText<typeof flip>
