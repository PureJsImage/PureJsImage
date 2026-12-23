import type { BlockDefinition, BlockText } from '../block.ts'
export const flatten = {
  parameters: {
    corners: {
      type: 'array',
      items: {
        type: 'object',
        properties: { x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 } },
        required: ['x', 'y'],
        additionalProperties: false,
      },
      minItems: 4,
      maxItems: 4,
    },
  },
  optional: ['corners'],

  accepts: ['values', 'color'],
  gives: 'same',
  otherNames: ['rectify'],
  example: [{ flatten: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
export const text = {
  purpose:
    'Fit the four corners of a page to the image rectangle. Use a dark background or give the corners in order.',
  parameters: {
    corners:
      'Four { x, y } points in pixels, clockwise from top left. The bottom right edge is at width, height.',
  },
} as const satisfies BlockText<typeof flatten>
