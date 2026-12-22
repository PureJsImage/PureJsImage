import { type BlockDefinition, objectKinds } from '../block.ts'

export const objects = {
  purpose:
    'Find groups of touching marked pixels and measure each one. Use threshold first. Numbered objects stay apart, even where they touch. Gives a table with one row per object, and a picture of the numbers.',
  parameters: {
    connectivity: {
      type: 'integer',
      enum: [4, 8],
      default: 8,
      description: 'Neighbours that touch in a mask: 4 for sides only, 8 to include corners.',
    },
  },
  accepts: objectKinds,
  gives: 'labels',
  table: true,
  otherNames: ['label', 'connectedComponents', 'regionprops', 'analyzeParticles'],
  example: [{ threshold: { above: 100 } }, { objects: {} }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
