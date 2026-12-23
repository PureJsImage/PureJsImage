import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

const level = [
  { type: 'number' },
  { enum: ['otsu', 'li', 'triangle'] },
  {
    type: 'object',
    properties: { deviations: { type: 'number', minimum: 0 } },
    required: ['deviations'],
    additionalProperties: false,
  },
] as const

const rules = `'otsu' cuts the image into two groups of values that are as far apart as possible. It always cuts, even when there are no objects.
'li' also makes two groups and gives small or dim objects more room.
'triangle' looks for a bend between the histogram peak and the longer tail.
{ deviations: 3 } marks what lies 3 noise deviations from the median. It suits a few objects on a flat background.`

export const threshold = {
  parameters: {
    above: { anyOf: level },
    below: { anyOf: [level[0], { enum: [...level[1].enum, 'local'] }, level[2]] },
    component,
  },
  some: ['above', 'below'],
  optional: ['component'],
  refused: {
    auto: `'auto' is not a rule, because no rule suits every image. Use one of these:\n${rules}`,
  },
  accepts: everyKind,
  gives: 'mask',
  otherNames: ['binarize', 'segment', 'otsu', 'li', 'inRange'],
  example: [{ threshold: { above: 100 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    "Use 'below' with 'local' alone for dark ink on 8 or 16 bit pages. It uses Sauvola in a reflected 31 by 31 window with k = 0.2. Mark pixels strictly above or below a value, or between two when both are set. 'otsu', 'li' and 'triangle' find the value from the whole image. { deviations: n } is n noise deviations above the median, or below it for \"below\". The deviation is 1.4826 times the median distance from the median. It turns missing samples into background (0), which dilation can mark.",
  parameters: {
    above: "Mark values greater than this number, 'otsu', 'li', 'triangle' or { deviations: n }.",
    below:
      "Use 'local' alone for dark ink on uneven paper. Mark values less than this number, 'otsu', 'li', 'triangle' or { deviations: n }.",
  },
} as const satisfies BlockText<typeof threshold>
