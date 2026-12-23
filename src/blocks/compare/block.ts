import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const compare = {
  parameters: {
    with: { type: 'image' },
    align: { type: 'string', enum: ['auto'] },
    tolerance: { type: 'number', minimum: 0 },
    ignore: {
      type: 'array',
      minItems: 1,
      maxItems: 128,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['x', 'y', 'width', 'height'],
        properties: {
          x: { type: 'integer', minimum: 0 },
          y: { type: 'integer', minimum: 0 },
          width: { type: 'integer', minimum: 1 },
          height: { type: 'integer', minimum: 1 },
        },
      },
    },
    size: {
      type: 'integer',
      minimum: 64,
      maximum: 8192,
      default: 1568,
    },
  },
  optional: ['align', 'ignore', 'tolerance'],
  accepts: everyKind,
  gives: 'color',
  table: true,
  otherNames: ['diff', 'difference', 'ssim', 'pixelmatch', 'visualDiff'],
  example: [{ blur: { sigma: 1 } }, { compare: { with: 'source' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Show how two images of the same place differ. The first row describes the whole image: the share of pixels that differ, the mean and largest difference, and the structural similarity, 1 for equal images. It is undefined if no 7 by 7 window has finite values. For RGB, ciede2000 is the mean color difference in sRGB. Up to five more rows give the largest changed rectangles, without a similarity. Numbered objects are matched instead: matched, missed and extra objects, and F1. The picture shows "with", this image and the difference: red is higher than in "with", blue is lower. A pixel that is missing in only one image differs.',
  parameters: {
    align: 'Find the position of this picture in the other one. Compare the overlap.',
    ignore: 'Skip these rectangles in the current image.',
    tolerance: 'Count a change when the largest component difference exceeds this number.',
    with: 'The image to compare with, such as the earlier version.',
    size: 'Longest side of the picture. The images are made smaller by a whole number.',
  },
} as const satisfies BlockText<typeof compare>
