import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const calculate = {
  parameters: {
    formula: { type: 'string' },
    with: { type: 'images' },
  },
  optional: ['with'],
  accepts: everyKind,
  gives: 'values',
  otherNames: ['math', 'expression', 'ratio', 'subtract', 'ndvi'],
  example: [{ calculate: { formula: 'image / 255' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Calculate every sample with a formula. "image" is the present image, and "with" gives names to other images of the same place. The formula takes + - * / ( ), abs, sqrt, log, exp, min, max and pow. Results are float64. A sample that is missing in one of the images stays missing. Alpha is left out.',
  parameters: {
    formula: 'Such as "(nir - image) / (nir + image)".',
    with: 'Other images by the name that the formula uses.',
  },
} as const satisfies BlockText<typeof calculate>
