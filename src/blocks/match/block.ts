import { type BlockDefinition, everyKind } from '../block.ts'

export const match = {
  purpose:
    'Resample the image onto the pixels of another image in the same coordinate system. Values and colors are interpolated, and averaged when the new pixels are larger. Masks and numbered objects take the nearest pixel, so read a file of classes with the kind "labels". Pixels outside the image are missing, and missing pixels stay missing. When only one image has a position and both have the same size, the position is taken over and no sample changes.',
  parameters: {
    with: {
      type: 'image',
      description: 'The image whose pixels are used. Its samples are not read.',
    },
  },
  accepts: everyKind,
  gives: 'same',
  otherNames: ['resample', 'align', 'warp', 'reproject', 'regrid'],
  example: [{ match: { with: 'source' } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
