import type { LoadStep } from '../blocks/kernels.ts'
import { invalidInput } from '../errors.ts'
import type { ImageInput } from '../source.ts'
import { type ConvertHost, sourceOf } from './convert.ts'

/** How `convert` opens the inputs of a browser. */
export const browserHost: Omit<ConvertHost<ImageInput>, 'platform'> = {
  async file(input, options) {
    const name =
      typeof Blob === 'function' && input instanceof Blob && 'name' in input
        ? input.name
        : undefined
    const source = await sourceOf(input, options)
    return { source, name: typeof name === 'string' ? name : undefined }
  },
  async resolve(input, options) {
    return (await import('../inspect/source.ts')).inspectionInput(input, options)
  },
}

/** The steps that a recipe needs. A chain brings its own. */
export const recipeSteps: LoadStep = async (block) => {
  if (block === 'resize') return import('../blocks/resize/kernel.ts')
  if (block === 'component') return import('../blocks/component/kernel.ts')
  throw invalidInput(`A recipe has no step "${block}".`)
}
