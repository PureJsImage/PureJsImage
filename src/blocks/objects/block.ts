import { type BlockDefinition, type BlockText, objectKinds } from '../block.ts'

export const objects = {
  parameters: {
    connectivity: {
      type: 'integer',
      enum: [4, 8],
      default: 8,
    },
    measure: { type: 'image' },
  },
  optional: ['measure'],
  accepts: objectKinds,
  gives: 'labels',
  table: true,
  otherNames: [
    'label',
    'connectedComponents',
    'regionprops',
    'analyzeParticles',
    'zonalStatistics',
  ],
  example: [{ threshold: { above: 100 } }, { objects: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition

export const text = {
  purpose:
    'Find groups of touching marked pixels and measure each one. Use threshold first. Numbered objects stay apart, even where they touch. Gives a table with one row per object, and a picture of the numbers. Missing samples of a measured image are left out.',
  parameters: {
    connectivity: 'Neighbours that touch in a mask: 4 for sides only, 8 to include corners.',
    measure:
      'An image of the same place, such as another channel. Adds its mean, minimum and maximum inside each object to the table. Colors are measured as gray.',
  },
} as const satisfies BlockText<typeof objects>
