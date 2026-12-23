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
        images: ['source', { steps: [{ blur: { sigma: 2 } }] }],
      },
    },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose: 'Center pictures in equal cells. Name the previous image too. Missing values are black.',
  parameters: {
    images: 'Give "source", step names, programs or JavaScript chains in reading order.',
    columns: 'Pictures per row. By default the square root of the number of pictures rounded up.',
    labels: 'One line below each picture, in order.',
    gap: 'Gap in pixels. By default it follows the cell size.',
    size: 'Maximum side in pixels. Opened images can use a smaller stored level. Programs keep their level.',
    background: 'Color behind pictures, labels and gaps in #rrggbb.',
  },
} as const satisfies BlockText<typeof montage>
