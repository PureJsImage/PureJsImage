import type { inspect as Inspect } from '../inspect/index.ts'
import { checkOptions } from '../inspect/options.ts'
import type { SelectionOptions } from '../inspect/selection.ts'
import { inspectionInput } from '../inspect/source.ts'
import { splitPicture } from '../picture.ts'
import type { ImageInput } from '../source.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'
import { inspectParts } from './inspect-parts.ts'

/** `inspect` with only these codecs and readers. */
export function createInspect(formats: ToolsOptions = {}): typeof Inspect {
  const platform = platformOf(formats, 'createInspect')
  return withParts<typeof Inspect>(async (input, options = {}) => {
    const address = splitPicture<ImageInput | URL, SelectionOptions>(input, options)
    checkOptions('inspect', address.options)
    const source = await inspectionInput(address.file, address.options)
    const { inspect } = await import('../inspect/address.ts')
    return inspect(source.input, source.options, await platform.formats.discover())
  }, inspectParts)
}
