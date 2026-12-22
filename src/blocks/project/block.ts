import { type BlockDefinition, type BlockText, everyKind } from '../block.ts'

export const project = {
  parameters: {
    method: { type: 'string', enum: ['maximum', 'minimum', 'mean'] },
    axis: { type: 'string' },
  },
  optional: ['axis'],
  accepts: everyKind,
  gives: 'same',
  planes: true,
  otherNames: ['zProject', 'projection', 'maxProjection', 'mip', 'average'],
  example: [{ project: { axis: 'z', method: 'maximum' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Combine all positions along one axis, such as z or time, into one image: the maximum, the minimum or the mean of each pixel. Open the file with "at": { "z": "all" }. One plane is in memory at a time. Missing samples are left out, and a pixel that is missing everywhere stays missing.',
  parameters: { axis: 'The axis that "at" opened with "all".' },
} as const satisfies BlockText<typeof project>
