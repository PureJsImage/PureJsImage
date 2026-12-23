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
    { gray: {}, name: 'gray' },
    { merge: { green: 'gray', magenta: { steps: [{ blur: { sigma: 1 } }] } } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

const given = 'Draw one value per pixel in this color.'

export const text = {
  purpose:
    'Add single channels as colored light. Name each image, including the previous one. Missing samples add no light.',
  parameters: {
    red: given,
    green: given,
    blue: given,
    cyan: given,
    magenta: given,
    yellow: given,
    gray: given,
    ranges:
      'Black and full color, such as { "red": { "min": 100, "max": 4000 } }. Missing ends use percentiles 1 and 99 for measured values or the limits of the type.',
  },
} as const satisfies BlockText<typeof merge>
