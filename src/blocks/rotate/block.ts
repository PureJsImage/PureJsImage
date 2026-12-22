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
    'Turn an image clockwise. Multiples of 90 change no sample, and positions still refer to the source. Any other angle mixes four pixels into one, enlarges the image and leaves its corners empty: transparent in colors, missing in values, 0 in masks and numbered objects. Positions count pixels of the new image then. A map is turned north up before.',
  parameters: { degrees: 'Clockwise. A negative angle turns the other way.' },
} as const satisfies BlockText<typeof rotate>
