import { type BlockDefinition, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

const level = [{ type: 'number' }, { enum: ['otsu'] }] as const

export const threshold = {
  purpose:
    "Mark pixels strictly above or strictly below a value. 'otsu' finds the value that separates two groups best in the whole image. The result is 1 where the test passes and 0 elsewhere, including missing samples.",
  parameters: {
    above: { anyOf: level, description: "Mark values greater than this number, or 'otsu'." },
    below: { anyOf: level, description: "Mark values less than this number, or 'otsu'." },
    component,
  },
  choose: ['above', 'below'],
  optional: ['component'],
  accepts: everyKind,
  gives: 'mask',
  otherNames: ['binarize', 'segment', 'otsu'],
  example: [{ threshold: { above: 100 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
