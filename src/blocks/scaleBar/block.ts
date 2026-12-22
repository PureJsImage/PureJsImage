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
  example: [{ scaleBar: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Draw a horizontal bar with its length in the unit of the image, or in pixels without a known scale. Missing pixels are black.',
  parameters: {
    length:
      'Length in the horizontal axis unit, or in output pixels without a known scale. By default the longest 1, 2 or 5 times a power of ten within a quarter of the width. The bar rounds to the nearest pixel.',
    position: 'Corner of the picture for the bar and its label.',
    size: 'Capital letter height in output pixels. The bar thickness follows it. By default the letters fit the picture.',
    color: 'Bar and letter color in #rrggbb. The background is black or white for contrast.',
  },
} as const satisfies BlockText<typeof scaleBar>
