import type { BlockDefinition, BlockText } from '../block.ts'
export const pageFacts = {
  parameters: {},

  table: true,
  accepts: ['values', 'color', 'mask'],
  gives: 'same',
  otherNames: ['blankPage'],
  example: [{ pageFacts: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose:
    'Estimate whether a page is empty or shows a spread. Read empty, twoPages and splitX from the table. Check the split before cropping.',
  parameters: {},
} as const satisfies BlockText<typeof pageFacts>
