import { type BlockDefinition, type BlockText, objectKinds } from '../block.ts'

export const outline = {
  parameters: {
    on: {
      type: 'string',
      default: 'source',
    },
    width: {
      type: 'integer',
      minimum: 1,
      maximum: 16,
      default: 1,
    },
    color: { type: 'color', default: '#00ff00' },
    fill: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      default: 0,
    },
  },
  accepts: objectKinds,
  gives: 'color',
  otherNames: ['contour', 'boundaries', 'drawContours'],
  example: [{ threshold: { above: 100 } }, { objects: {} }, { outline: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Draw the edges of marked pixels or numbered objects on the source picture or on a named earlier image. Use it after threshold, objects or keep, and look at the result before you trust a count.',
  parameters: {
    on: 'Picture to draw on: source, or the name of an earlier step.',
    width:
      'Line width in full-resolution pixels, drawn inside each object. At least one pixel of the level that was read.',
    color: 'Color of the edges and the fill.',
    fill: 'How much of the color covers the inside of each object: 0 is nothing, 1 hides the picture.',
  },
} as const satisfies BlockText<typeof outline>
