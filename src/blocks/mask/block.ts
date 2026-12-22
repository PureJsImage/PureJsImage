import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const mask = {
  parameters: {
    with: {
      type: 'image',
      accepts: ['mask', 'labels'],
    },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['maskBy', 'where', 'cutout', 'clip'],
  example: [{ mask: { with: { steps: [{ threshold: { above: 128 } }] } } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Keep the pixels that a mask or numbered objects mark. All others become missing, so later steps leave them out. In an image that is a mask or numbered objects itself, they become 0.',
  parameters: {
    with: 'The marked pixels: the name of a step, or a program that ends with a mask.',
  },
} as const satisfies BlockText<typeof mask>
