import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const rotate = {
  parameters: {
    degrees: {
      type: 'number',
      minimum: -360,
      maximum: 360,
    },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['turn', 'rot90', 'deskew', 'straighten', 'transpose'],
  example: [{ rotate: { degrees: 90 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Turn clockwise. Quarter turns preserve samples and source positions. Other turns blend four pixels (nearest for masks and labels), leave empty corners and start new coordinates. Maps start north up.',
  parameters: { degrees: 'Clockwise. A negative angle turns the other way.' },
} as const satisfies BlockText<typeof rotate>
