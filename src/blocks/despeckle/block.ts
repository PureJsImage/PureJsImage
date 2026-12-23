import type { BlockDefinition, BlockText } from '../block.ts'
export const despeckle = {
  parameters: {},

  accepts: ['values', 'color', 'mask'],
  gives: 'same',
  otherNames: [],
  example: [{ despeckle: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose:
    'Replace isolated dark or light pixels with the surrounding color. Use an 8 or 16 bit scan or a mask.',
  parameters: {},
} as const satisfies BlockText<typeof despeckle>
