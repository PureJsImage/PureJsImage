import { type BlockDefinition, everyKind } from '../block.ts'

export const region = {
  purpose:
    'Keep a rectangle. Positions count from the top left of the source image at full resolution, also after an earlier region.',
  parameters: {
    x: { type: 'integer', minimum: 0, description: 'Left edge in full-resolution pixels.' },
    y: { type: 'integer', minimum: 0, description: 'Top edge in full-resolution pixels.' },
    width: { type: 'integer', minimum: 1, description: 'Width in full-resolution pixels.' },
    height: { type: 'integer', minimum: 1, description: 'Height in full-resolution pixels.' },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['crop', 'extract', 'roi'],
  example: [{ region: { x: 0, y: 0, width: 64, height: 64 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
