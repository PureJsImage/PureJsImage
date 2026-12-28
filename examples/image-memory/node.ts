import { FileSink } from 'purejsimage'
import { thumbnail } from './thumbnail.ts'

/** Choose a fresh path in a private directory for each upload. */
export function savePhoto(file: Uint8Array, path: string) {
  return thumbnail(file, new FileSink(path))
}
