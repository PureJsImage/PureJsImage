import type { LoadStep } from '../blocks/kernels.ts'
import { browserHost } from '../convert/browser-host.ts'
import { createConvert as createEntry } from '../convert/convert.ts'
import type { ConvertRecipe } from '../convert/recipe.ts'
import type { ConvertFacts, ConvertInput, ConvertOptions, ConvertResult } from '../convert/types.ts'
import { invalidInput } from '../errors.ts'
import type { SinkOptions } from '../programs/types.ts'
import type { ImageInput } from '../source.ts'
import { convertParts } from './convert-parts.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'

/** The steps that a recipe needs. A chain brings its own. */
const recipeSteps: LoadStep = async (block) => {
  if (block === 'resize') return import('../blocks/resize/kernel.ts')
  if (block === 'component') return import('../blocks/component/kernel.ts')
  throw invalidInput(`A recipe has no step "${block}".`)
}

export function convertWith(platform: () => Promise<ReturnType<typeof platformOf>>) {
  const entry = createEntry<ImageInput>({ ...browserHost, platform })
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
