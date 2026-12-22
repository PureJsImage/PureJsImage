import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { corners, ink, size } from '../text/block.ts'

const length = { type: 'number', exclusiveMinimum: 0 } as const

export const scaleBar = {
  parameters: {
    length,
    autoLength: length,
    position: { type: 'string', enum: corners, default: 'bottom-right' },
    size,
    color: ink,
  },
  optional: ['length', 'autoLength', 'size'],
  accepts: everyKind,
  gives: 'color',
  otherNames: ['scalebar', 'scaleMarker'],
  example: [{ scaleBar: { position: 'bottom-left' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose: 'Draw a horizontal scale bar with a length label. Missing pixels are black.',
  parameters: {
    length:
      'Keep this number in horizontal axis units or pixels. By default draw the longest 1, 2 or 5 times a power of ten within a quarter of the width, such as 5 km for 5000 m.',
    autoLength:
      'Saved length in file units with an automatic label. Leave it out if you set length.',
    position: 'Corner for the bar and label.',
    size: 'Capital height in pixels. The bar thickness follows it. Letters fit by default.',
    color: 'Bar and letter color in #rrggbb on black or white for contrast.',
  },
} as const satisfies BlockText<typeof scaleBar>
