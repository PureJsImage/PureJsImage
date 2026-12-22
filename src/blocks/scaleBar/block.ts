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
      'Keep this number in the horizontal axis unit, or in pixels without a scale. By default use the longest 1, 2 or 5 times a power of ten within a quarter of the width and label it in a convenient unit, such as 5 km for 5000 m.',
    autoLength:
      'A saved length in the same input unit with automatic label units. Leave it out when you set length.',
    position: 'Corner of the picture for the bar and its label.',
    size: 'Capital letter height in output pixels. The bar thickness follows it. By default the letters fit the picture.',
    color: 'Bar and letter color in #rrggbb. The background is black or white for contrast.',
  },
} as const satisfies BlockText<typeof scaleBar>
