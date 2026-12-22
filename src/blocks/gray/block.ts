import { type BlockDefinition, everyKind } from '../block.ts'

export const gray = {
  purpose:
    'Turn colors into one gray component with Rec. 709 weights, as grayscale() does. Alpha is left out. A gray image stays as it is. A pixel is missing when all of its colors are.',
  parameters: {},
  accepts: everyKind,
  gives: 'same',
  otherNames: ['grayscale', 'greyscale', 'luminance', 'rgb2gray'],
  example: [{ gray: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
