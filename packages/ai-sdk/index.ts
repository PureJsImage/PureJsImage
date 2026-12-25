import type { ImageInput } from 'purejsimage/browser'
import { Look, type LookFile, type LookOptions } from '../shared/look.ts'
import { LookProblem } from '../shared/look-request.ts'
import { clean } from '../shared/look-text.ts'
import { type ImageTools, type LookInput, type LookOutput, toolsOf } from './tool.ts'

export type { ImageTools, LookInput, LookOptions, LookOutput }

/** Files by name, or a function that gets one, such as from the storage of a user. */
export type ImageFiles =
  | Readonly<Record<string, ImageInput>>
  | ((name: string, signal: AbortSignal) => Promise<ImageInput | undefined>)

export interface ImageToolsOptions extends LookOptions {
  readonly files: ImageFiles
}

/** Core takes the name of a second file only as a relative path. One other name would stop every call. */
function isRelative(name: string) {
  const parts = name.split('/')
  return (
    name.trim().length > 0 &&
    name.length <= 1024 &&
    parts.length <= 64 &&
    !/[\\:\p{Cc}]/u.test(name) &&
    !parts.some((part) => part === '' || part === '.' || part === '..')
  )
}

/** The last part of an address or path, as the name that says what the file is. */
function lastPart(name: string) {
  if (isRelative(name)) return name
  const last = name
    .replace(/^(\w+:\/\/[^?#]*).*$/su, '$1')
    .replace(/^.*[\\/]/su, '')
    .replace(/[:\p{Cc}]+/gu, '_')
    .slice(-200)
  return isRelative(last) ? last : undefined
}

async function fileNamed(
  files: ImageFiles,
  name: string,
  signal: AbortSignal,
): Promise<LookFile<ImageInput>> {
  const last = lastPart(name)
  const named = last === undefined ? {} : { name: last }
  if (typeof files === 'function') {
    const input = await files(name, signal)
    if (input) return { input, version: input, ...named }
    throw new LookProblem('There is no file with this name. Use the exact name of a file.')
  }
  const input = Object.hasOwn(files, name) ? files[name] : undefined
  if (!input) {
    const names = Object.keys(files)
    throw new LookProblem(
      names.length
        ? `There is no file with this name. The files are: ${names
            .slice(0, 30)
            .map((other) => JSON.stringify(clean(other)))
            .join(', ')}${names.length > 30 ? ` and ${names.length - 30} more` : ''}.`
        : 'There are no files yet. Ask the person to add one.',
    )
  }
  // Some formats keep the pixels in a second file next to the header.
  const companions = Object.entries(files).flatMap(([other, value]) =>
    other === name || !isRelative(other) ? [] : [{ name: other, input: value }],
  )
  return { input, version: input, ...named, ...(companions.length ? { companions } : {}) }
}

/**
 * Tools for `generateText` and `streamText` that show images and PDF pages from memory. They work in
 * Node.js, browsers and edge functions. For a folder on disk, import `imageTools` from
 * `@purejsimage/ai-sdk/node`.
 */
export function imageTools({ files, ...options }: ImageToolsOptions): ImageTools {
  return toolsOf(
    new Look<ImageInput>({
      file: (name, signal) => fileNamed(files, name, signal),
      library: {
        inspect: async (input, more) => (await import('purejsimage/browser')).inspect(input, more),
        openView: async (input, more) =>
          (await import('purejsimage/browser')).openView(input, more),
        preview: async (input, more) => (await import('purejsimage/inspect')).preview(input, more),
        openPdfPages: async (input, more) =>
          (await import('purejsimage/pdf-pages')).openPdfPages(input, more),
      },
    }),
    options,
  )
}
