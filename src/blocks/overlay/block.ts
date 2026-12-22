import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const overlay = {
  parameters: {
    with: { type: 'image', accepts: ['values', 'mask', 'labels'] },
    opacity: { type: 'number', exclusiveMinimum: 0, maximum: 1, default: 0.5 },
    color: { type: 'color' },
    palette: { type: 'string', enum: ['grayscale', 'viridis', 'magma', 'inferno', 'plasma'] },
    range: { type: 'span' },
  },
  optional: ['color', 'palette', 'range'],
  accepts: everyKind,
  gives: 'color',
  otherNames: ['blend', 'heatmap', 'label2rgb', 'addWeighted', 'drawMask'],
  example: [{ overlay: { with: { steps: [{ threshold: { above: 100 } }] } } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Blend a mask, numbered objects or a heat map over the image. Missing and unmarked pixels leave the image unchanged.',
  parameters: {
    with: 'An earlier step name or a program.',
    opacity: 'At 1 the overlay hides the image.',
    color: 'Mask color. Magenta (#ff00ff) by default.',
    palette: 'Colors for values. Viridis by default.',
    range: 'Values at the ends of the palette. Missing ends use percentiles 1 and 99.',
  },
} as const satisfies BlockText<typeof overlay>
