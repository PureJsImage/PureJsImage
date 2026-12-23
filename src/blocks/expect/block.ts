import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const expect = {
  parameters: {
    rows: { type: 'span' },
    marked: { type: 'span' },
  },
  optional: ['rows', 'marked'],
  accepts: everyKind,
  gives: 'same',
  otherNames: ['assert', 'verify', 'check'],
  example: [
    { threshold: { above: 100 } },
    { objects: {} },
    { expect: { rows: { min: 1 }, marked: { max: 60 } } },
  ],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Fail when a result is not as expected, so that a saved program can check new files. It runs for every kind of result. The image and the table go on unchanged. A missing pixel is not marked. When it fails, a file that goes to a sink is aborted and not closed.',
  parameters: {
    rows: 'Rows of the table before this step, such as { "min": 40, "max": 80 } objects.',
    marked: 'Percent of all pixels that a mask or numbered objects mark, from 0 to 100.',
  },
} as const satisfies BlockText<typeof expect>
