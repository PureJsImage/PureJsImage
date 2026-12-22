import { type BlockDefinition, everyKind } from '../block.ts'

export const resize = {
  purpose:
    'Make an image smaller. Nothing is enlarged. A photo is resized as resize() does it, and other samples are averaged. Missing samples are left out of an average. A mask becomes the share of marked pixels, and numbered objects keep their numbers. Later window sizes count resized pixels. Positions and areas still count full-resolution pixels.',
  parameters: {
    width: { type: 'integer', minimum: 1, description: 'Largest width in pixels.' },
    height: { type: 'integer', minimum: 1, description: 'Largest height in pixels.' },
    fit: {
      type: 'string',
      enum: ['inside', 'cover', 'contain', 'fill'],
      default: 'inside',
      description:
        'With both sides set: inside keeps the shape, cover cuts from the center, contain adds a border and fill stretches.',
    },
    background: {
      type: 'string',
      description:
        'Border of contain around colors, such as "#ffffff", which is the default. Around measured values the border is missing.',
    },
  },
  either: ['width', 'height'],
  optional: ['width', 'height', 'background'],
  accepts: everyKind,
  gives: 'smaller',
  otherNames: ['scale', 'downscale', 'downsample', 'shrink', 'thumbnail', 'rescale', 'zoom'],
  example: [{ resize: { width: 1000 } }],
  load: () => import('./kernel.ts'),
} as const satisfies BlockDefinition
