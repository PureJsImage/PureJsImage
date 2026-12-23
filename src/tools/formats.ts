import { checkKeys } from '../blocks/definitions.ts'
import type { LoadStep } from '../blocks/kernels.ts'
import { browserPlatform } from '../browser-platform.ts'
import type { ImageCodec } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import type { FormatPlatform } from '../inspect/formats.ts'
import { type FileReader, givenFormats } from '../inspect/given-formats.ts'

export interface ToolsOptions {
  /** Codecs for pictures, such as `pngCodec`. They read pictures and write them. */
  readonly codecs?: readonly ImageCodec[]
  /**
   * Readers for scientific files, maps and documents, such as `gsfReader` or `pdfReader`. A reader
   * goes before the codecs, so leave out the reader of a picture format when its codec is enough.
   */
  readonly readers?: readonly FileReader[]
}

const noSteps: LoadStep = (block) => {
  throw invalidInput(`Use createTools for the step "${block}".`)
}

/** Only these codecs and readers, on what a browser offers. */
export function platformOf(
  options: ToolsOptions,
  creator: string,
  steps: LoadStep = noSteps,
): FormatPlatform {
  const { codecs = [], readers = [], ...unknown } = options
  checkKeys(unknown, ['codecs', 'readers'], `${creator} option`)
  return { ...browserPlatform, formats: givenFormats([...codecs], [...readers]), steps }
}

// Without a use, a bundler leaves the parts out and asks for them later.
const used = new WeakMap<object, readonly object[]>()

/** Bundle the parts that `made` would load when it needs them. An app in one file cannot load them. */
export function withParts<T extends object>(made: T, parts: readonly object[]): T {
  used.set(made, parts)
  return made
}
