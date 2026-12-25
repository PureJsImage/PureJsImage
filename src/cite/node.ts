import type { ImageInput } from '../node-source.ts'
import { type PictureInput, splitPicture } from '../picture.ts'
import { nodeInput } from '../view/node.ts'
import { citeWith } from './cite.ts'
import { reopenWith } from './open.ts'
import type {
  Citation,
  CiteAnswer,
  CiteOptions,
  PictureOptions,
  ReopenedCitation,
} from './types.ts'

export { checkCitation } from './check.ts'
export type * from './types.ts'

export interface OpenCitationOptions extends PictureOptions {
  /** The file to look into: a path, a URL, a File or bytes. */
  readonly file: ImageInput | URL
}

/** Find a value in a PDF, or name a part of any picture, and get a citation that opens again. */
export async function cite(
  input: PictureInput<ImageInput | URL, CiteOptions>,
  options: CiteOptions = {},
): Promise<CiteAnswer> {
  const address = splitPicture<ImageInput | URL, CiteOptions>(input, options)
  return citeWith(nodeInput(address.file), address.options)
}

/** Look at the place of a citation again, and tell whether it still shows the same. */
export async function openCitation(
  citation: Citation | string,
  { file, ...options }: OpenCitationOptions,
): Promise<ReopenedCitation> {
  return reopenWith(citation, nodeInput(file), options)
}
