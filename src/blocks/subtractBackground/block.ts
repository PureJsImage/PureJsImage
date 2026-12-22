import { type BlockDefinition, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

export const subtractBackground = {
  purpose:
    'Make an uneven background flat, so that one threshold suits the whole image. "size" is for light that changes from place to place, and "surface" is for a tilted or bent height map. The result is the difference from the background, so it is near zero where there are no objects. Missing samples do not count and stay missing.',
  parameters: {
    size: {
      type: 'number',
      minimum: 2,
      maximum: 8192,
      description:
        'Side of the cells in full-resolution pixels. Use at least twice the width of an object. The cells are adjusted so that a whole number of them fits. The background is the median of 3 by 3 cells, joined with straight lines. Near the sides it follows the light less well, so use "surface" for a steady tilt.',
    },
    surface: {
      type: 'integer',
      minimum: 1,
      maximum: 3,
      description:
        'Fit one surface to the whole image with least squares: 1 is a plane, 2 is bent once, 3 is bent twice.',
    },
    percentile: {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description:
        'With "size": the value of a cell that is its background. Default 50, the median. Use about 10 for bright objects that cover half of a cell or more, and 90 for dark ones.',
    },
    component,
  },
  choose: ['size', 'surface'],
  optional: ['percentile', 'component'],
  accepts: everyKind,
  gives: 'values',
  otherNames: [
    'rollingBall',
    'topHat',
    'flatten',
    'level',
    'levelling',
    'detrend',
    'planeFit',
    'flatField',
    'removeBackground',
  ],
  example: [{ subtractBackground: { size: 64 } }, { threshold: { above: 'li' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
