import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

export const statistics = {
  parameters: { component },
  optional: ['component'],
  accepts: everyKind,
  gives: 'same',
  table: true,
  otherNames: ['stats', 'mean', 'describe'],
  example: [{ statistics: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Measure one component: `count`, `finiteCount`, `invalidCount`, `min`, `max`, `mean` and `populationStandardDeviation` of the samples that are present. Gives a table with one row and passes the image on.',
  parameters: {},
} as const satisfies BlockText<typeof statistics>
