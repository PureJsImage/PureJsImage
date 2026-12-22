import type { BlockDefinition } from '../block.ts'

export const morphology = {
  purpose:
    "Grow or shrink the marked pixels of a mask with a disc. 'open' removes marks that the disc does not fit in, and 'close' fills narrow gaps. Pixels outside the image and missing samples count neither as marked nor as background, so an object at the edge is not worn away there. A missing sample is never marked.",
  parameters: {
    operation: {
      type: 'string',
      enum: ['dilate', 'erode', 'open', 'close'],
      description:
        "'dilate' grows, 'erode' shrinks, 'open' shrinks and then grows, 'close' grows and then shrinks.",
    },
    radius: {
      type: 'number',
      minimum: 1,
      maximum: 64,
      description:
        'Radius of the disc in full-resolution pixels, at every level. A pixel belongs to the disc when its middle does.',
    },
  },
  accepts: ['mask'],
  gives: 'mask',
  otherNames: [
    'dilate',
    'erode',
    'open',
    'close',
    'opening',
    'closing',
    'binaryDilation',
    'binaryErosion',
    'binaryOpening',
    'binaryClosing',
  ],
  example: [{ threshold: { above: 100 } }, { morphology: { operation: 'open', radius: 2 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
