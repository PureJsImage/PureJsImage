import { inspectionInput } from '../inspect/source.ts'
import { type LocateInput, type LocateOptions, locateWith } from '../locate/input.ts'
import type { Result } from '../locate/match.ts'
import type { ImageInput } from '../source.ts'
import { platformOf, type ToolsOptions, withParts } from './formats.ts'
import { locateParts } from './locate-parts.ts'

type Locate = (
  part: LocateInput<ImageInput | URL>,
  options: LocateOptions<ImageInput | URL>,
) => Promise<Result>

/** `locate` with only these codecs and readers. */
export function createLocate(formats: ToolsOptions = {}): Locate {
  const platform = platformOf(formats, 'createLocate')
  const locate: Locate = (part, options) => locateWith(part, options, inspectionInput, platform)
  return withParts(locate, locateParts)
}
