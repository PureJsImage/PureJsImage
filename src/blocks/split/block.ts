import { type BlockDefinition, type BlockText, objectKinds } from '../block.ts'

export const split = {
  parameters: {
    depth: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: 256,
      default: 1,
    },
  },
  accepts: objectKinds,
  gives: 'labels',
  otherNames: ['watershed', 'declump', 'separate', 'distanceTransform'],
  example: [
    { threshold: { above: 'otsu' } },
    { fillHoles: {} },
    { split: { depth: 1 } },
    { objects: {} },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Separate round objects that touch, and number the parts. An object is cut where it is narrow: each part has its own middle, and the cut follows the lowest distance to the edge between them. Works best on round objects of similar size, so check the outline. Holes and rough edges make extra parts: use blur and fillHoles first. Numbered objects are never joined.',
  parameters: {
    depth:
      'How much wider a part must be than the narrow place beside it, as a radius in full-resolution pixels. A larger number makes fewer parts.',
  },
} as const satisfies BlockText<typeof split>
