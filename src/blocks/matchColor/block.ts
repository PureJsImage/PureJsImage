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
    'Give an image the brightness and colors of another one, so that both can be compared by eye: each channel gets the histogram of the same channel in "with". The other image can show another place and have another size. Do not measure brightness after it. Whole numbers of 8 and 16 bits match exactly. Other values are counted in 65,536 steps, so single samples far from the others can be off, and the report says by how much. A missing sample stays missing.',
  parameters: {
    with: 'The image whose colors are taken: the name of an earlier step, or a program of its own.',
  },
} as const satisfies BlockText<typeof matchColor>
