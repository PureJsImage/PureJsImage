import { Look, type LookOptions } from '../shared/look.ts'
import { fileBelow, nodeLibrary } from '../shared/look-folder.ts'
import { type ImageTools, type LookInput, type LookOutput, toolsOf } from './tool.ts'

export type { ImageTools, LookInput, LookOptions, LookOutput }

export interface FolderToolsOptions extends LookOptions {
  /** The tools open files below this folder only, or below one of these. Links out of it do not work. */
  readonly folder: string | readonly string[]
}

/** Tools for `generateText` and `streamText` that show images and PDF pages from a folder. */
export function imageTools({ folder, ...options }: FolderToolsOptions): ImageTools {
  const folders = typeof folder === 'string' ? [folder] : folder
  return toolsOf(
    new Look<string>({ file: (path) => fileBelow(path, folders), library: nodeLibrary }),
    options,
  )
}
