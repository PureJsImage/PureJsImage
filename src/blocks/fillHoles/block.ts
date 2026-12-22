import type { BlockDefinition } from '../block.ts'

export const fillHoles = {
  purpose:
    'Mark the background that is closed in by marked pixels. A hole is closed when no way over the sides of pixels leads to the edge of the image, so a gap at a corner does not open it. Missing samples count as background.',
  parameters: {
    maxArea: {
      type: 'number',
      exclusiveMinimum: 0,
      description:
        'Fill only holes up to this area, in full-resolution pixels. Without it, every hole is filled.',
    },
  },
  optional: ['maxArea'],
  accepts: ['mask'],
  gives: 'mask',
  otherNames: ['binaryFillHoles', 'removeSmallHoles', 'fill'],
  example: [{ threshold: { above: 100 } }, { fillHoles: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
