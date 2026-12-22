import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { corners, ink, size } from '../text/block.ts'

export const scaleBar = {
  parameters: {
    length: { type: 'number', exclusiveMinimum: 0 },
    position: { type: 'string', enum: corners, default: 'bottom-right' },
    size,
    color: ink,
  },
  optional: ['length', 'size'],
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
      'Length in the horizontal axis unit, or in pixels without one. By default the longest 1, 2 or 5 times a power of ten within a quarter of the width. The label uses a readable unit, such as 5 km for 5000 m.',
    position: 'Corner for the bar and label.',
    size: 'Capital height in pixels. The bar thickness follows it. Letters fit by default.',
    color: 'Bar and letter color in #rrggbb on black or white for contrast.',
  },
} as const satisfies BlockText<typeof scaleBar>
