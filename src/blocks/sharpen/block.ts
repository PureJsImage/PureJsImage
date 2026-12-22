import type { BlockDefinition, BlockText } from '../block.ts'

export const sharpen = {
  parameters: {
    sigma: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: 64,
      default: 1,
    },
    amount: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: 10,
      default: 1,
    },
  },
  accepts: ['color', 'values'],
  gives: 'numbers',
  otherNames: ['unsharp', 'unsharpMask', 'sharpness'],
  example: [{ sharpen: { sigma: 1.5, amount: 0.8 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Make edges stronger: add the difference between the image and a blurred copy of it. Colors stay in their range and opacity does not change. Measured values may go beyond their old range, so do not measure brightness after it. A missing sample stays missing, and the edge of the image repeats outside.',
  parameters: {
    sigma: 'Standard deviation of the blur in full-resolution pixels, at every level.',
    amount: 'How much of the difference is added.',
  },
} as const satisfies BlockText<typeof sharpen>
