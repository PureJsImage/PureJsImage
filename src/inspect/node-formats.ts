import { loadStep } from '../blocks/kernels.ts'
import { nodePlatform } from '../node-platform.ts'
import type { FormatPlatform } from './formats.ts'
import { allFormats } from './image-codec.ts'

export const nodeFormats: FormatPlatform = { ...nodePlatform, formats: allFormats, steps: loadStep }
