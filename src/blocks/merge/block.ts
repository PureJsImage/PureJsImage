import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

const color = { type: 'image', accepts: ['color', 'values', 'mask'] } as const
const names = ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'gray'] as const

export const merge = {
  parameters: {
    red: color,
    green: color,
    blue: color,
    cyan: color,
    magenta: color,
    yellow: color,
    gray: color,
    ranges: { type: 'spans', names },
  },
  some: names,
  optional: ['ranges'],
  accepts: everyKind,
  gives: 'color',
  otherNames: ['mergeChannels', 'composite', 'falseColor', 'rgb', 'stackChannels'],
  example: [
    { blur: { sigma: 1, component: 0 }, name: 'smooth' },
    { merge: { green: 'smooth', magenta: { steps: [{ component: { index: 0 } }] } } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

const given = 'An image with one value per pixel that is drawn in this color.'

export const text = {
  purpose:
    'Draw images with one value per pixel in one color each and add them up, such as the channels of a microscope or the bands of a satellite. Every image is named, also the one before this step: use "source" or its name. The report says which values are drawn as black and as full color, and how many lie outside. The images must have the same pixels. A missing sample adds no light.',
  parameters: {
    red: given,
    green: given,
    blue: given,
    cyan: given,
    magenta: given,
    yellow: given,
    gray: given,
    ranges:
      'The values that are drawn as black and as full color, for each color, such as { "red": { "min": 100, "max": 4000 } }. An end that is left out is percentile 1 or 99 of measured values, and the end of the type for others.',
  },
} as const satisfies BlockText<typeof merge>
