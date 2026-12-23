import type { BlockDefinition, BlockText } from '../block.ts'
export const straighten = {
  parameters: {},

  accepts: ['values', 'color'],
  gives: 'same',
  otherNames: ['deskew'],
  example: [{ straighten: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose:
    'Turn lines up to 15 degrees back to horizontal. Check the angle and confidence in the report. The page keeps its size.',
  parameters: {},
} as const satisfies BlockText<typeof straighten>
