import { type BlockDefinition, objectKinds } from '../block.ts'

export const outline = {
  purpose:
    'Draw the edges of marked pixels or numbered objects in green on the source picture or on a named earlier image. Use it after threshold or objects.',
  parameters: {
    on: {
      type: 'string',
      default: 'source',
      description: 'Picture to draw on: source, or the name of an earlier step.',
    },
    width: {
      type: 'integer',
      minimum: 1,
      maximum: 16,
      default: 1,
      description:
        'Line width in full-resolution pixels, drawn inside each object. At least one pixel of the level that was read.',
    },
  },
  accepts: objectKinds,
  gives: 'color',
  otherNames: ['contour', 'boundaries', 'drawContours'],
  example: [{ threshold: { above: 100 } }, { objects: {} }, { outline: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
