import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const montage = {
  parameters: {
    images: { type: 'array', items: 'image', minItems: 1, maxItems: 64 },
    columns: { type: 'integer', minimum: 1, maximum: 64 },
    labels: { type: 'array', items: 'string', minItems: 1, maxItems: 64 },
    gap: { type: 'integer', minimum: 0, maximum: 4096 },
    size: { type: 'integer', minimum: 1 },
    background: { type: 'color', default: '#ffffff' },
  },
  optional: ['columns', 'labels', 'gap', 'size'],
  accepts: everyKind,
  gives: 'color',
  otherNames: ['contactSheet', 'makeMontage'],
  example: [
    {
      montage: {
        images: ['source', { steps: [{ flip: { direction: 'horizontal' } }] }],
        columns: 2,
      },
    },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Put pictures in rows, centered in equal cells. Include the preceding image by name. Missing values are black.',
  parameters: {
    images:
      'In reading order, give each image as "source", an earlier step name or a program. A chain also works in JavaScript.',
    columns: 'Pictures per row. By default the square root of the number of pictures rounded up.',
    labels:
      'One line per picture in the same order. Labels sit below the pictures. Leave out the list for no labels.',
    gap: 'Space between cells in output pixels. By default it follows the cell size.',
    size: 'Limit the longer side of each picture in pixels. Smaller images keep their size. An opened image can use a smaller stored level. Programs keep their own level.',
    background: 'Color in #rrggbb behind transparent pixels, labels and gaps.',
  },
} as const satisfies BlockText<typeof montage>
