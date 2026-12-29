import type { LoadStep } from '../blocks/kernels.ts'
import { invalidInput } from '../errors.ts'
import type { ImageInput } from '../source.ts'
import { type ConvertHost, sourceOf } from './convert.ts'

// Only pass the suffix and the declared type to the reporter. Neither selects a codec.
export function declaredInput(input: unknown, name?: string) {
  const blob = typeof Blob === 'function' && input instanceof Blob ? input : undefined
  const file = blob && 'name' in blob && typeof blob.name === 'string' ? blob.name : undefined
  const extension = (name ?? file ?? (typeof input === 'string' ? input : ''))
    .match(/\.([a-z0-9]+)$/iu)?.[1]
    ?.toLowerCase()
  return { ...(extension && { extension }), ...(blob?.type && { mimeType: blob.type }) }
}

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
