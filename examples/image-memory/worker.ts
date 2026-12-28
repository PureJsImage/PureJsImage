import { webSink } from 'purejsimage/streams'
import { thumbnail } from './thumbnail.ts'

export function savePhoto(file: Uint8Array, output: WritableStream<Uint8Array>) {
  return thumbnail(file, webSink(output))
}
