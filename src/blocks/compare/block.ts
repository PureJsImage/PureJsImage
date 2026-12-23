import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const compare = {
  parameters: {
    with: { type: 'image' },
    size: {
      type: 'integer',
      minimum: 64,
      maximum: 8192,
      default: 1568,
    },
  },
  accepts: everyKind,
  gives: 'color',
  table: true,
  otherNames: ['diff', 'difference', 'ssim', 'pixelmatch', 'visualDiff'],
  example: [{ blur: { sigma: 1 } }, { compare: { with: 'source' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Find out how two images of the same place differ. The first row of the table describes the whole image: the share of pixels that differ, the mean and the largest difference, and the structural similarity, which is 1 when no pixel differs. For unequal images it is undefined if no complete 7 by 7 window gives a finite result. Rectangle rows have no similarity score. Up to five more rows give the largest changed rectangles. Numbered objects are matched instead: matched, missed and extra objects, and F1. The picture shows "with", this image and the difference, where red is higher and blue is lower than in "with". A pixel that is missing in only one image differs.',
  parameters: {
    with: 'The image to compare with, such as the earlier version.',
    size: 'Longest side of the picture. The images are made smaller by a whole number.',
  },
} as const satisfies BlockText<typeof compare>
