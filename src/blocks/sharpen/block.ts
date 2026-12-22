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
    'Add the difference from a blurred copy to strengthen edges. Opacity and missing samples stay unchanged. Measure brightness before sharpening.',
  parameters: {
    sigma: 'Standard deviation of the blur in full-resolution pixels, at every level.',
    amount: 'How much of the difference is added.',
  },
} as const satisfies BlockText<typeof sharpen>
