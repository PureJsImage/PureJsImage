import type { Area } from '../engine/types.ts'
import { ImageError } from '../errors.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import type { InspectionOptions } from '../inspect/types.ts'
import type { SizeOptions } from '../view/model-sizes.ts'
import { nodeHost } from './node-host.ts'
import { drawnPage, pageText } from './page.ts'

/** The page of a PDF that a command shows, or nothing when the reader of figures takes the file. */
export const commandPage = (
  input: string | URL,
  options: InspectionOptions,
  fonts?: string,
  view?: { zoom: Area | undefined; size: SizeOptions },
  width?: number,
) => drawnPage(nodeHost, input, options, fonts, view, width)

/** `locate` takes no flags for a page or a figure, so tell how to save one. */
export function savedFirst(error: unknown, args: readonly string[]) {
  if (!(error instanceof ImageError)) return error
  const [facts] = /^(?:This PDF has|Page \d+ (?:has|is)) [^.]+\./u.exec(error.message) ?? []
  if (!facts) return error
  const files = args.filter((arg) => /\.pdf$/iu.test(arg))
  const file = files.length === 1 ? quoted(files[0] ?? '') : 'FILE'
  return new ImageError(
    error.code,
    `${facts} locate takes one picture and has no flags for a page or a figure. Save the one you want with purejsimage convert ${file} NEW.png and --page N or --dataset N, and use NEW.png here. To search every scan and figure of the PDF files in a folder, use purejsimage copies FOLDER --of PICTURE.`,
  )
}

export async function textCommand(args: string[], signal: AbortSignal) {
  const { text, notes } = await pageText(nodeHost, args, signal)
  for (const note of notes) process.stderr.write(`${JSON.stringify(note)}\n`)
  return text
}
