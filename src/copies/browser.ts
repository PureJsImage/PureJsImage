import { browserFormats } from '../inspect/browser-formats.ts'
import type { Question } from './address.ts'
import { findCopiesWith, type Options } from './browser-input.ts'
import type { Listed } from './run.ts'

export type { Index, Options } from './browser-input.ts'

export const findCopies = (files: Iterable<Question<Listed>>, options?: Options) =>
  findCopiesWith(browserFormats, files, options)
