import { throwIfAborted } from '../abort.ts'
import { type ImageCodec, sourceFacts } from '../codec.ts'
import { walkJpegMarkers } from '../codecs/jpeg-marker-walk.ts'
import { truncatedInput } from '../errors.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { ImageLimits } from '../limits.ts'
import { type ImageSource, MemorySource, SourceReader } from '../source.ts'

/** One value for each pixel, and maybe an opacity. */
export const isGray = ({
  colorSpace = '',
  channels,
  components,
  chromaSubsampling,
}: PhotoMetadata) =>
  colorSpace !== 'indexed' &&
  (chromaSubsampling === '400' || /gray/iu.test(colorSpace) || (channels ?? components ?? 3) < 3)

export const headerBytes = 2048

/** Gray with more than 8 bits is measured data. As a picture it would come out almost black. */
export const holdsValues = (metadata: PhotoMetadata, codec: ImageCodec) =>
  isGray(metadata) && (metadata.bitDepth ?? 8) > 8 && !codec[sourceFacts]?.grayIsPicture

/** What a file holds beside its pixels. A missing field means that it could not be checked. */
export interface Held {
  readonly exif?: boolean
  readonly icc?: boolean
  readonly xmp?: boolean
  /** Where the photo was taken. */
  readonly position?: boolean
  readonly losslessWebp?: boolean
}

interface Part {
  readonly kind: 'exif' | 'icc' | 'xmp' | 'text' | 'losslessWebp'
  readonly start: number
  readonly length: number
  /** The text is compressed or encoded, so it is not searched. */
  readonly packed?: boolean
}

const maximumParts = 65_536
const maximumText = 16 * 1024 * 1024
const latin = new TextDecoder('latin1')
const text = (bytes: Uint8Array, start = 0, end = bytes.length) =>
  latin.decode(bytes.subarray(start, end))
const positionText = /GPSL|GPSPos|atitude|geo:lat/u

/** Look for the GPS directory of an EXIF block. A damaged block counts as one that has it. */
export function exifPosition(exif: Uint8Array): boolean {
  const order = text(exif, 0, 2)
  if (exif.length < 8 || (order !== 'II' && order !== 'MM')) return true
  const little = order === 'II'
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  const start = view.getUint32(4, little)
  if (start + 2 > exif.length) return true
  const count = view.getUint16(start, little)
  if (start + 2 + 12 * count > exif.length) return true
  for (let i = 0; i < count; i++)
    if (view.getUint16(start + 2 + 12 * i, little) === 0x8825) return true
  return false
}

const damaged = () => truncatedInput('A metadata block is damaged')

async function* jpegParts(reader: SourceReader, size: number): AsyncGenerator<Part> {
  reader.position = 2
  while (reader.position + 4 <= size) {
    if ((await reader.readByte()) !== 0xff) throw damaged()
    let marker = await reader.readByte()
    while (marker === 0xff) marker = await reader.readByte()
    if (marker === 0xda || marker === 0xd9) return
    const high = await reader.readByte()
    const length = high * 256 + (await reader.readByte()) - 2
    const start = reader.position
    if (length < 0 || start + length > size) throw damaged()
    if (marker === 0xfe) yield { kind: 'text', start, length }
    else if (marker >= 0xe0 && marker <= 0xef) {
      const name = text(await reader.read(Math.min(length, 35)))
      if (marker === 0xe1 && name.startsWith('Exif\0\0'))
        yield { kind: 'exif', start: start + 6, length: length - 6 }
      else if (marker === 0xe1 && name.startsWith('http://ns.adobe.com/x'))
        // Long XMP is split over several blocks, so a name can be cut in two.
        yield { kind: 'xmp', start, length, packed: name.includes('extension') }
      else if (marker === 0xe2 && name.startsWith('ICC_PROFILE\0'))
        yield { kind: 'icc', start, length }
      else yield { kind: 'text', start, length }
    }
    reader.position = start + length
  }
}

const pngText = ['tEXt', 'zTXt', 'iTXt']

async function* pngParts(reader: SourceReader, size: number): AsyncGenerator<Part> {
  reader.position = 8
  while (reader.position + 12 <= size) {
    const header = await reader.read(8)
    const length = new DataView(header.buffer, header.byteOffset, 8).getUint32(0)
    const type = text(header, 4)
    const start = reader.position
    if (type === 'IEND') return
    if (start + length + 4 > size) throw damaged()
    if (type === 'eXIf') yield { kind: 'exif', start, length }
    if (type === 'iCCP') yield { kind: 'icc', start, length, packed: true }
    if (pngText.includes(type)) {
      const head = await reader.read(Math.min(length, 81))
      const keyword = text(head).split('\0')[0] ?? ''
      const raw = keyword.match(/^Raw profile type (?:APP1|(exif)|(xmp)|(ic[cm]))/iu)
      yield {
        kind:
          keyword === 'XML:com.adobe.xmp' || raw?.[2]
            ? 'xmp'
            : raw?.[3]
              ? 'icc'
              : raw
                ? 'exif'
                : 'text',
        start,
        length,
        packed: !!raw || type === 'zTXt' || (type === 'iTXt' && head[keyword.length + 1] === 1),
      }
    }
    reader.position = start + length + 4
  }
}

const webpKinds: Readonly<Record<string, Part['kind'] | undefined>> = {
  VP8L: 'losslessWebp',
  EXIF: 'exif',
  ICCP: 'icc',
  'XMP ': 'xmp',
}

async function* webpParts(reader: SourceReader, size: number): AsyncGenerator<Part> {
  reader.position = 12
  while (reader.position + 8 <= size) {
    const header = await reader.read(8)
    const length = new DataView(header.buffer, header.byteOffset, 8).getUint32(4, true)
    const start = reader.position
    if (start + length > size) throw damaged()
    const kind = webpKinds[text(header, 0, 4)]
    if (kind) yield { kind, start, length }
    // The last chunk may lack its padding byte.
    reader.position = Math.min(size, start + length + (length & 1))
  }
}

const containers: Readonly<
  Record<string, ((reader: SourceReader, size: number) => AsyncGenerator<Part>) | undefined>
> = { jpeg: jpegParts, png: pngParts, webp: webpParts }

/** Read the metadata blocks of a JPEG, PNG or WebP. The pixels are skipped. */
async function readParts(
  walk: NonNullable<(typeof containers)[string]>,
  source: ImageSource,
  signal?: AbortSignal,
): Promise<Held> {
  const held: Partial<Record<Exclude<Part['kind'], 'text'>, boolean>> = {
    exif: false,
    icc: false,
    xmp: false,
  }
  let position = false
  let unsure = false
  let count = 0
  const reader = new SourceReader(source, 0, 4096)
  for await (const { kind, start, length, packed } of walk(reader, source.size)) {
    throwIfAborted(signal)
    if (kind !== 'text') held[kind] = true
    if (kind === 'icc' || kind === 'losslessWebp' || position) continue
    if (packed || ++count > maximumParts || length > maximumText) unsure = true
    else {
      const data = await source.read(start, length, signal ? { signal } : {})
      // The EXIF of a WebP can repeat the marker of a JPEG.
      const skip = text(data, 0, 6) === 'Exif\0\0' ? 6 : 0
      position = kind === 'exif' ? exifPosition(data.subarray(skip)) : positionText.test(text(data))
    }
  }
  return position || !unsure ? { ...held, position } : held
}

// These have no place for EXIF, ICC or XMP.
const plain = ['netpbm', 'qoi', 'hdr']

/** What the file says it holds, from its header blocks. */
export async function heldMetadata(
  codec: ImageCodec,
  source: ImageSource,
  limits: ImageLimits,
  frame: number,
  signal?: AbortSignal,
): Promise<Held> {
  const { format } = codec
  if (plain.includes(format)) return { exif: false, icc: false, xmp: false, position: false }
  const walk = containers[format]
  try {
    if (walk) return await readParts(walk, source, signal)
    const facts = codec[sourceFacts]?.held
    if (facts) return await facts(source, frame, signal ? { signal } : {})
    if (!codec.preservedMetadata) return {}
    if (codec[sourceFacts]?.iccOnly) {
      const { icc } = await codec.preservedMetadata(source, limits, { icc: true, exif: false })
      return { icc: icc !== undefined }
    }
    const { exif, icc, xmp } = await codec.preservedMetadata(source, limits, {
      exif: true,
      icc: true,
      xmp: true,
      ...(signal ? { signal } : {}),
    })
    return {
      exif: exif !== undefined,
      icc: icc !== undefined,
      xmp: xmp !== undefined,
      position: (!!exif && exifPosition(exif)) || (!!xmp && positionText.test(text(xmp))),
    }
  } catch {
    throwIfAborted(signal)
    return {}
  }
}

/**
 * Phones append a second photo or a short film after the image, with a position of their own. A
 * JPEG can also carry blocks between its scans, which the walk over its header does not reach.
 */
function endsWithImage(format: string, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (format === 'webp') return view.getUint32(4, true) + 8 >= bytes.length
  if (format === 'png') return text(bytes, bytes.length - 8, bytes.length - 4) === 'IEND'
  if (format === 'gif') return bytes.at(-1) === 0x3b
  if (format !== 'jpeg') return true
  let end = 0
  for (const segment of walkJpegMarkers(bytes, { maximumMarkerCount: maximumParts })) {
    if (segment.scanIndex && (segment.marker >= 0xe0 || segment.marker === 0xfe)) return false
    end = segment.end
  }
  return end === bytes.length
}

/** Only a file whose metadata rules out a position can come back unchanged. */
export async function safeToKeep(
  codec: ImageCodec,
  bytes: Uint8Array,
  limits: ImageLimits,
): Promise<Held | undefined> {
  try {
    if (!endsWithImage(codec.format, bytes)) return
  } catch {
    return
  }
  if (codec.format === 'gif') return positionText.test(text(bytes)) ? undefined : {}
  const held = await heldMetadata(codec, new MemorySource(bytes), limits, 0)
  return held.position === false ? held : undefined
}
