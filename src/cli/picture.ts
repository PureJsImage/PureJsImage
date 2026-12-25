import { invalidInput } from '../errors.ts'
import { formatsOf } from './endings.ts'
import type { CommandHost } from './host.ts'

/** The format of a picture for a model, by the end of its name. */
export function pictureFormat(output: string) {
  const [format] = formatsOf(output) ?? []
  if (format === 'png' || format === 'jpeg') return format
  throw invalidInput(`Models take PNG and JPEG here. End the name "${output}" in .png or .jpg.`)
}

/** Write a file that a command can make again. The same content is no conflict. */
export async function writePicture<File>(
  host: CommandHost<File>,
  path: string,
  data: Uint8Array,
  overwrite: boolean,
  signal: AbortSignal,
) {
  if (path.length > 1024) throw invalidInput('Choose a shorter output name.')
  const present = await host.present(path, data)
  if (present === 'same') return
  if (present === 'other' && !overwrite)
    throw invalidInput(
      `"${path}" exists already and holds something else. Add --overwrite to replace it, or --output NEW_NAME.`,
    )
  await host.write(path, data, present === 'other', signal)
}
