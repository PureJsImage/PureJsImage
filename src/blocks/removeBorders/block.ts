import type { BlockDefinition, BlockText } from '../block.ts'
export const removeBorders = {
  parameters: {},

  accepts: ['values', 'color', 'mask'],
  gives: 'same',
  otherNames: ['clearBorders'],
  example: [{ removeBorders: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose:
    'Paint solid black scan borders white. Each strip must touch an edge and cover at most 15% of the page.',
  parameters: {},
} as const satisfies BlockText<typeof removeBorders>
