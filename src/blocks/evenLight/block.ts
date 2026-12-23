import type { BlockDefinition, BlockText } from '../block.ts'
export const evenLight = {
  parameters: {},

  accepts: ['values', 'color'],
  gives: 'same',
  otherNames: ['correctLighting'],
  example: [{ evenLight: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose: 'Lighten shadows on paper while keeping the colors of photos. Use an 8 or 16 bit scan.',
  parameters: {},
} as const satisfies BlockText<typeof evenLight>
