import { browserHost, recipeSteps } from '../convert/browser-host.ts'
import { createSingleConvert } from '../convert/convert.ts'
import type { ConvertRecipe } from '../convert/recipe.ts'
import type { ConvertFacts, ConvertInput, ConvertOptions, ConvertResult } from '../convert/types.ts'
import type { SinkOptions } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import { convertParts } from './convert-parts.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'

type Options = Omit<ConvertOptions, 'maxManagedBytes'>

export function convertWith(platform: () => Promise<ReturnType<typeof platformOf>>) {
  const entry = createSingleConvert<ImageInput>({ ...browserHost, platform })
  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options: Options & SinkOptions,
  ): Promise<ConvertFacts>
  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options?: Options,
  ): Promise<ConvertResult>
  function convert(
    input: ConvertInput<ImageInput>,
    recipe: ConvertRecipe,
    options?: Options,
  ): Promise<ConvertFacts> {
    return entry.convert(input, recipe, options)
  }
  return convert
}

/** `convert` with only these codecs and readers. */
export function createConvert(formats: ToolsOptions = {}) {
  const platform = platformOf(formats, 'createConvert', recipeSteps)
  return withParts(
    convertWith(async () => platform),
    convertParts,
  )
}
