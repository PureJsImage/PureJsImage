import type { BlockDefinition, BlockText } from '../block.ts'

export const fillHoles = {
  parameters: {
    maxArea: {
      type: 'number',
      exclusiveMinimum: 0,
    },
  },
  optional: ['maxArea'],
  accepts: ['mask'],
  gives: 'mask',
  otherNames: ['binaryFillHoles', 'removeSmallHoles', 'fill'],
  example: [{ threshold: { above: 100 } }, { fillHoles: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Mark the background that is closed in by marked pixels. A hole is closed when no way over the sides of pixels leads to the edge of the image, so a gap at a corner does not open it. Missing samples count as background.',
  parameters: {
    maxArea:
      'Fill only holes up to this area, in full-resolution pixels. Without it, every hole is filled.',
  },
} as const satisfies BlockText<typeof fillHoles>
