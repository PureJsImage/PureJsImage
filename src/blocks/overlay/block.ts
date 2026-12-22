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
  example: [
    { overlay: { with: { steps: [{ blur: { sigma: 8, component: 0 } }] }, palette: 'magma' } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Draw another image over this one, partly transparent: marked pixels of a mask in one color, numbered objects in a color each, or measured values in a palette. Both images must have the same pixels. Where the other image is missing, not marked or background, this image stays as it is. The report says which values the palette covers and how many lie outside.',
  parameters: {
    with: 'What to draw: the name of an earlier step, or a program of its own.',
    opacity: 'How much of the other image covers this one: 1 hides it.',
    color: 'Color of the marked pixels of a mask. Magenta (#ff00ff) when it is left out.',
    palette: 'Colors of measured values. Viridis when it is left out.',
    range:
      'The measured values at both ends of the palette. An end that is left out is percentile 1 or 99.',
  },
} as const satisfies BlockText<typeof overlay>
