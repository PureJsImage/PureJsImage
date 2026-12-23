import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export const size = { type: 'integer', minimum: 8, maximum: 256 } as const
export const ink = { type: 'color', default: '#ffffff' } as const

export const text = {
  parameters: {
    text: { type: 'string' },
    position: { type: 'string', enum: corners, default: 'top-left' },
    size,
    color: ink,
  },
  optional: ['size'],
  accepts: everyKind,
  gives: 'color',
  otherNames: ['drawText', 'annotate'],
  example: [{ text: { text: 'A' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const description = {
  purpose: 'Label one corner. Missing pixels are black.',
  parameters: {
    text: 'Up to 256 Latin letters, digits, punctuation or symbols such as µ, Å and ° on one line.',
    position: 'Corner for the label.',
    size: 'Capital height in pixels. By default it follows the shorter side and shrinks to fit.',
    color: 'Letter color in #rrggbb on black or white for contrast.',
  },
} as const satisfies BlockText<typeof text>
