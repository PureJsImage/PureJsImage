import type { AbortOptions } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'

const unreadable = () => invalidInput('The camera tags are damaged.')

/** Where a file keeps its camera tags: on a page, in EXIF and XMP items, or only in EXIF. */
export const tagPlace = (format: string, animated: boolean): 'page' | 'items' | 'exif' => {
  if (format === 'tiff') return 'page'
  return format === 'heif' || format === 'jpegxl' || (format === 'avif' && !animated)
    ? 'items'
    : 'exif'
}

/** These readers return an RGB profile that can be checked before it is written again. */
export const readsRgbProfile = (format: string): boolean =>
  ['png', 'jpeg', 'webp', 'avif', 'heif', 'tiff'].includes(format)

/** Read only the selected TIFF page and its capture time. A TIFF can be much larger than EXIF. */
export async function pageTags(
  source: ImageSource,
  limits: Readonly<ImageLimits>,
  frame: number,
  signal: Readonly<AbortOptions>,
  damaged: () => void,
): Promise<ReadonlyMap<number, string>> {
  const { readTiffDocument } = await import('./tiff-read.ts')
  const doc = await readTiffDocument(source, { ...signal, ...limits })
  const page = doc.topLevelDirectories[doc.frameStarts[frame] ?? -1]
  if (!page) throw unreadable()
  const text = new Map<number, string>()
  for (const tag of [271, 272, 315, 0x8298]) {
    try {
      const field = await page.getTag(tag, { ...signal, maxBytes: 4096 })
      if (field?.kind === 'ascii') text.set(tag, field.value)
      else if (field) damaged()
    } catch {
      damaged()
    }
  }
  try {
    const link = await page.getTag(0x8769, signal)
    if (link) {
      if (link.kind !== 'numbers' || link.values.length !== 1 || doc.bigTiff) throw unreadable()
      const base = link.values[0]
      if (!base || base < 8) throw unreadable()
      const read = async (at: number, length: number) => {
        const bytes = await doc.readBytes(at, length, { ...signal, maxBytes: 49152 })
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      }
      const le = doc.littleEndian
      const count = (await read(base, 2)).getUint16(0, le)
      const table = await read(base + 2, count * 12)
      const seen = new Set<number>()
      for (let p = 0; p < table.byteLength; p += 12) {
        const tag = table.getUint16(p, le)
        if (![0x9003, 0x9011, 0x9291].includes(tag)) continue
        const size = table.getUint32(p + 4, le)
        if (seen.has(tag) || table.getUint16(p + 2, le) !== 2 || !size || size > 32) {
          text.delete(tag)
          seen.add(tag)
          damaged()
          continue
        }
        seen.add(tag)
        const offset = size <= 4 ? base + 2 + p + 8 : table.getUint32(p + 8, le)
        const data = await doc.readBytes(offset, size, { ...signal, maxBytes: 32 })
        if (data[size - 1] !== 0 || data.some((b) => b > 127)) throw unreadable()
        text.set(tag, String.fromCharCode(...data.subarray(0, -1)))
      }
    }
  } catch {
    damaged()
  }
  return text
}
