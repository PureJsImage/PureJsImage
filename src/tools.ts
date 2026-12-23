import type { Opening } from './blocks/chain.ts'
import { checkKeys } from './blocks/definitions.ts'
import { createEntry, type OpenOptions, type RunOptions } from './blocks/entry.ts'
import * as host from './blocks/host.ts'
import { browserPlatform } from './browser-platform.ts'
import type { ImageCodec } from './codec.ts'
import { browserHost } from './convert/browser-host.ts'
import { createConvert } from './convert/convert.ts'
import type { ConvertRecipe } from './convert/recipe.ts'
import type { ConvertFacts, ConvertInput, ConvertOptions, ConvertResult } from './convert/types.ts'
import type { FormatPlatform } from './inspect/formats.ts'
import { type FileReader, givenFormats } from './inspect/given-formats.ts'
import * as source from './inspect/source.ts'
import type { PictureInput } from './picture.ts'
import type { Program, SinkOptions } from './programs/types.ts'
import type { ImageInput } from './source.ts'
import { parts } from './tools-parts.ts'
import * as disk from './view/browser-disk.ts'

export * from './blocks/public.ts'
export * from './convert/public.ts'
export type { FileReader } from './inspect/given-formats.ts'
export { directoryEntries as folderSink } from './writers/directory.ts'

// Without a use, a bundler leaves the parts out and asks for them later.
const used = new WeakMap<object, readonly object[]>()

export interface ToolsOptions {
  /** Codecs for pictures, such as `pngCodec`. They read pictures and write them. */
  readonly codecs?: readonly ImageCodec[]
  /**
   * Readers for scientific files and maps, such as `gsfReader`. A reader goes before the codecs, so
   * leave out the reader of a picture format when its codec is enough.
   */
  readonly readers?: readonly FileReader[]
}

/**
 * `openImage`, `run` and `convert` with only these codecs and readers. Use it for an app that must
 * be one file. The short imports load every other part when a file needs it.
 */
export function createTools({ codecs = [], readers = [], ...unknown }: ToolsOptions = {}) {
  checkKeys(unknown, ['codecs', 'readers'], 'createTools option')
  const formats = givenFormats([...codecs], [...readers])
  const platform = async (): Promise<FormatPlatform> => ({ ...browserPlatform, formats })
  const blocks = createEntry<ImageInput>(
    async (input, options) => source.inspectionInput(input, options),
    platform,
    async () => host,
    async () => disk.browserDisk(),
  )
  const entry = createConvert<ImageInput>({ ...browserHost, platform })

  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options: ConvertOptions & SinkOptions,
  ): Promise<ConvertFacts>
  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options?: ConvertOptions,
  ): Promise<ConvertResult>
  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options?: ConvertOptions,
  ): Promise<ConvertFacts> {
    return entry.convert(input, recipe, options)
  }

  const openImage: (input: PictureInput<ImageInput | URL>, options?: OpenOptions) => Opening =
    blocks.openImage
  const run: (
    input: ImageInput | URL,
    program: Program,
    options?: RunOptions<ImageInput | URL>,
  ) => Opening = blocks.run
  const tools = { openImage, run, convert }
  used.set(tools, parts)
  return tools
}
