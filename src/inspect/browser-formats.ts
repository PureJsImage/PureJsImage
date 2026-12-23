import { loadStep } from '../blocks/kernels.ts'
import { browserPlatform } from '../browser-platform.ts'
import type { FormatPlatform } from './formats.ts'
import { allFormats } from './image-codec.ts'

export const browserFormats: FormatPlatform = {
  ...browserPlatform,
  formats: allFormats,
  steps: loadStep,
}
