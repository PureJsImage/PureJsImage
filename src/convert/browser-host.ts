import type { ImageInput } from '../source.ts'
import { type ConvertHost, sourceOf } from './convert.ts'

/** How `convert` opens the inputs of a browser. */
export const browserHost: Omit<ConvertHost<ImageInput>, 'platform'> = {
  async file(input, options) {
    const name = input instanceof Blob && 'name' in input ? input.name : undefined
    const source = await sourceOf(input, options)
    return { source, name: typeof name === 'string' ? name : undefined }
  },
  async resolve(input, options) {
    return (await import('../inspect/source.ts')).inspectionInput(input, options)
  },
}
