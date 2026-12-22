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
    'Measure one component: sample counts, minimum, maximum, mean and population standard deviation of the samples that are present. Gives a table with one row. The image goes on to the next step.',
  parameters: {},
} as const satisfies BlockText<typeof statistics>
