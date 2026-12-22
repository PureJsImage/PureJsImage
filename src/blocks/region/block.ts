import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const region = {
  parameters: {
    x: { type: 'integer', minimum: 0 },
    y: { type: 'integer', minimum: 0 },
    width: { type: 'integer', minimum: 1 },
    height: { type: 'integer', minimum: 1 },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['crop', 'extract', 'roi'],
  example: [{ region: { x: 0, y: 0, width: 64, height: 64 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Keep a rectangle. Positions count from the top left of the source image at full resolution, also after an earlier region.',
  parameters: {
    x: 'Left edge in full-resolution pixels.',
    y: 'Top edge in full-resolution pixels.',
    width: 'Width in full-resolution pixels.',
    height: 'Height in full-resolution pixels.',
  },
} as const satisfies BlockText<typeof region>
