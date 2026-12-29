import { browserPlatform } from '../browser-platform.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { allFormats } from '../inspect/image-codec.ts'
import { recipeSteps } from './browser-host.ts'

export const browserFormats: FormatPlatform = {
  ...browserPlatform,
  formats: allFormats,
  steps: recipeSteps,
}
