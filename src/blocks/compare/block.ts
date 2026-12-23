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
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Compare two images of the same place. The first row gives the share of pixels that differ, the mean and largest difference, and structural similarity. Similarity is 1 for equal images and undefined if no 7 by 7 window has finite values. For RGB, ciede2000 is the mean color difference. Up to 20 more rows locate likely changes. For 8-bit pictures, compare can filter out noise from compression and resizing. When paper, light or contrast differ in the whole picture, as in two scans of one page, the report says so and the places leave it out. The noise column gives the estimated level out of 255. This affects the places and the picture. The first row counts every difference. Small edits can be lost. The picture shows "with", this image and the difference. Red marks higher values or a changed color, and blue lower values. A pixel missing in only one image differs. For numbered objects the table gives matched, missed and extra objects and F1.',
  parameters: {
    align: 'Find the position of this picture in the other one. Compare the overlap.',
    ignore: 'Skip these rectangles in the current image.',
    tolerance:
      'Set a fixed limit instead of estimating noise. A pixel differs if any component differs by more than this number. Set 0 to see every difference.',
    with: 'The image to compare with, such as the earlier version.',
    size: 'Longest side of the picture. The images are made smaller by a whole number.',
  },
} as const satisfies BlockText<typeof compare>
