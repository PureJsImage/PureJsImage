import type { BlockDefinition, BlockText } from '../block.ts'

export const keep = {
  parameters: {
    area: { type: 'span' },
    touchingEdge: { type: 'boolean' },
  },
  columns: { type: 'span' },
  some: ['area', 'touchingEdge'],
  accepts: ['labels'],
  gives: 'labels',
  table: true,
  otherNames: ['removeSmall', 'removeSmallObjects', 'filterObjects', 'clearBorder', 'filter'],
  example: [
    { threshold: { above: 100 } },
    { objects: {} },
    { keep: { area: { min: 50 }, touchingEdge: false } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Keep the objects that fit, in the table and in the picture. Use it after objects. The limits themselves fit. The objects that stay have the same numbers as before. Every column of the table can have limits, such as aspectRatio: { max: 2 }. When several are set, an object must fit all of them.',
  parameters: {
    area: 'Smallest and largest area, in full-resolution pixels.',
    touchingEdge:
      'false drops the objects that touch the edge of the image, because part of them may be missing. true keeps only those.',
  },
  columns: 'Smallest and largest value in this column of the table.',
} as const satisfies BlockText<typeof keep>
