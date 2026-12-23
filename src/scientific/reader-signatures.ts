import { isRawHt } from '../codecs/jpeg2000-signature.ts'
import { photoReaders, readerSignatures } from './browser-reader-signatures.generated.ts'

export function signatureMatches(header: Uint8Array) {
  const matches: string[][] = []
  if (isRawHt(header)) matches.push(['purejsimage/jp2'])
  for (const [offset, bytes, ids] of readerSignatures) {
    if (offset + bytes.length > header.length) continue
    if (bytes.every((byte, index) => header[offset + index] === byte)) matches.push(ids)
  }
  return matches
}

/** Use the full index for ambiguous headers, unusual names and explicit reader choices. */
export function photoCandidates(header: Uint8Array, format: string, extension: string) {
  const id = `purejsimage/${format}`
  const photo = photoReaders.find((reader) => reader.id === id)
  if (!photo || (extension && !photo.extensions.includes(extension))) return
  const [matches, other] = signatureMatches(header)
  if (other || !matches?.includes(id)) return
  const candidates = photoReaders.filter((reader) => matches.includes(reader.id))
  if (candidates.length === matches.length) return candidates
}
