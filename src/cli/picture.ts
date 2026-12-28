import { invalidInput } from '../errors.ts'
import { formatsOf } from './endings.ts'
import type { CommandHost } from './host.ts'

export const inputConflict = (path: string) =>
  invalidInput(`"${path}" is an input. Choose a different --output name.`)

/** The format of a picture for a model, by the end of its name. */
export function pictureFormat(output: string) {
  const [format] = formatsOf(output) ?? []
  if (format === 'png' || format === 'jpeg') return format
  throw invalidInput(`Models take PNG and JPEG here. End the name "${output}" in .png or .jpg.`)
}

/** Check every destination before writing the first file. Identical files can stay. */
export async function writePicture<File>(
  host: CommandHost<File>,
  path: string,
  data: Uint8Array,
  overwrite: boolean,
  signal: AbortSignal,
  citation?: { path: string; data: Uint8Array },
) {
  const pending = []
  const outputs = [{ path, data }]
  if (citation) outputs.push(citation)
  for (const { path, data } of outputs) {
    if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
    const present = await host.present(path, data)
    if (present === 'same') continue
    if (present === 'other' && !overwrite)
      throw invalidInput(
        `"${path}" exists already and holds something else. Add --overwrite to replace it, or --output NEW_NAME.`,
      )
    pending.push({ path, data, replace: present === 'other' })
  }
  for (const file of pending) await host.write(file.path, file.data, file.replace, signal)
}
