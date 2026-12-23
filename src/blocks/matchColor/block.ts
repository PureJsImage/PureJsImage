import type { BlockDefinition, BlockText } from '../block.ts'

export const matchColor = {
  parameters: {
    with: {
      type: 'image',
      accepts: ['color', 'values'],
    },
  },
  accepts: ['color', 'values'],
  gives: 'numbers',
  otherNames: ['matchHistograms', 'histogramMatch', 'colorTransfer'],
  example: [
    { blur: { sigma: 20, component: 0 } },
    { matchColor: { with: { steps: [{ component: { index: 0 } }] } } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Match each channel histogram to another image for display. Measure brightness first. Counts are exact for 8 and 16 bit integers. For other values the report bounds the error from using 65,536 bins.',
  parameters: {
    with: 'The image whose colors are taken: the name of an earlier step, or a program of its own.',
  },
} as const satisfies BlockText<typeof matchColor>
