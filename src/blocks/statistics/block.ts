import { type BlockDefinition, everyKind } from '../block.ts'
import { component } from '../definitions.ts'

export const statistics = {
  purpose:
    'Measure one component: sample counts, minimum, maximum, mean and population standard deviation of the samples that are present. Gives a table with one row. The image goes on to the next step.',
  parameters: { component },
  optional: ['component'],
  accepts: everyKind,
  gives: 'same',
  table: true,
  otherNames: ['stats', 'mean', 'describe'],
  example: [{ statistics: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
