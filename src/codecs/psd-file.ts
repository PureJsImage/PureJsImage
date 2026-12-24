import type { AbortOptions } from '../abort.ts'
import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { type ImageSource, readExactly, SourceReader } from '../source.ts'

export const psdHeaderBytes = 26

export type PsdMode =
  | 'bitmap'
  | 'gray'
  | 'indexed'
  | 'rgb'
  | 'cmyk'
  | 'multichannel'
  | 'duotone'
  | 'lab'

const modes = new Map<number, PsdMode>([
  [0, 'bitmap'],
  [1, 'gray'],
  [2, 'indexed'],
  [3, 'rgb'],
  [4, 'cmyk'],
  [7, 'multichannel'],
  [8, 'duotone'],
  [9, 'lab'],
])

/** The channels that make the color of a pixel. All others are transparency or saved selections. */
export const colorChannels: Readonly<Record<PsdMode, number>> = {
  bitmap: 1,
  gray: 1,
  indexed: 1,
  rgb: 3,
  cmyk: 4,
  multichannel: 0,
  duotone: 1,
  lab: 3,
}

export type PsdDepth = 1 | 8 | 16 | 32

/** A part of the file. */
export interface Span {
  readonly offset: number
  readonly length: number
}

export interface PsdFile {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly depth: PsdDepth
  readonly mode: PsdMode
  /** PSB, the variant for large documents. Many of its lengths have twice the bytes. */
  readonly big: boolean
  /** The palette of indexed color, or the ink data of a duotone. */
  readonly modeData: Span
  readonly resources: ReadonlyMap<number, Span>
  /** The records and pixels of the layers. Empty in a file without layers. */
  readonly layers: Span
  /** The compression word of the merged picture, which its samples follow. */
  readonly picture: number
}

/** The resources that this reader uses. */
export const resource = {
  resolution: 1005,
  channelNames: 1006,
  thumbnail: 1036,
  icc: 1039,
  channelNamesUnicode: 1045,
  colorCount: 1046,
  transparentIndex: 1047,
  channelIds: 1053,
  version: 1057,
  exif: 1058,
  xmp: 1060,
  channelKinds: 1077,
} as const

const used = new Set<number>(Object.values(resource))
const maximumResources = 65_536
const maximumChannels = 56

export const uint16 = (data: Uint8Array, offset: number): number =>
  ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0)

export const int16 = (data: Uint8Array, offset: number): number =>
  (uint16(data, offset) << 16) >> 16

export const uint32 = (data: Uint8Array, offset: number): number =>
  uint16(data, offset) * 65_536 + uint16(data, offset + 2)

export const int32 = (data: Uint8Array, offset: number): number => uint32(data, offset) | 0

export const ascii = (data: Uint8Array, offset: number, length: number): string =>
  String.fromCharCode(...data.subarray(offset, offset + length))

/** A string of 16-bit units with its count in front. */
export function unicodeString(data: Uint8Array, offset = 0): string {
  const count = Math.min(uint32(data, offset), Math.floor((data.length - offset - 4) / 2))
  let text = ''
  for (let i = 0; i < count; i++) text += String.fromCharCode(uint16(data, offset + 4 + 2 * i))
  return text.replace(/\0+$/u, '')
}

/** A length field of 4 bytes, or of 8 bytes in the large variant. */
export async function readLength(reader: SourceReader, wide: boolean): Promise<number> {
  if (!wide) return uint32(await reader.read(4), 0)
  const data = await reader.read(8)
  const length = uint32(data, 0) * 2 ** 32 + uint32(data, 4)
  if (!Number.isSafeInteger(length)) throw invalidInput('A PSB length field is damaged')
  return length
}

export const isPsd = (header: Uint8Array): boolean =>
  ascii(header, 0, 4) === '8BPS' && header[4] === 0 && (header[5] === 1 || header[5] === 2)

function section(source: ImageSource, name: string, offset: number, length: number): Span {
  if (offset + length > source.size)
    throw truncatedInput(
      `This PSD is cut off. Its ${name} go on to byte ${offset + length}, and the file has ${source.size} bytes`,
    )
  return { offset, length }
}

// Older programs of the same family wrote blocks with these marks.
const resourceMarks = new Set(['8BIM', 'MeSa', 'AgHg', 'PHUT', 'DCSR'])

async function readResources(
  source: ImageSource,
  { offset, length }: Span,
  { signal }: AbortOptions,
): Promise<Map<number, Span>> {
  const found = new Map<number, Span>()
  const end = offset + length
  const reader = new SourceReader(source, offset, Math.max(16, Math.min(16_384, length)))
  for (let count = 0; reader.position + 12 <= end; count++) {
    if (count === maximumResources)
      throw limitExceeded(`This PSD has more than ${maximumResources} image resources`)
    if (count % 256 === 0) throwIfAborted(signal)
    const start = reader.position
    const head = await reader.read(7)
    if (!resourceMarks.has(ascii(head, 0, 4)))
      throw invalidInput(`The image resources of this PSD are damaged at byte ${start}`)
    const id = uint16(head, 4)
    const nameLength = head[6] ?? 0
    // The name and its length byte fill an even number of bytes.
    const lengthAt = reader.position + nameLength + (nameLength % 2 === 0 ? 1 : 0)
    if (lengthAt + 4 > end)
      throw invalidInput(`The image resources of this PSD are damaged at byte ${start}`)
    reader.skip(lengthAt - reader.position)
    const size = uint32(await reader.read(4), 0)
    if (reader.position + size > end)
      throw invalidInput(`Image resource ${id} of this PSD is longer than its section`)
    if (used.has(id) && !found.has(id)) found.set(id, { offset: reader.position, length: size })
    reader.skip(Math.min(size + (size % 2), end - reader.position))
  }
  return found
}

/** Read the header and find the sections. No pixel and no layer is read. */
export async function readPsdFile(
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<AbortOptions> = {},
): Promise<PsdFile> {
  if (source.size < psdHeaderBytes) throw truncatedInput('The PSD header is cut off')
  const header = await readExactly(source, 0, psdHeaderBytes)
  if (!isPsd(header)) throw invalidInput('This is not a PSD or PSB file')
  const big = header[5] === 2
  const channels = uint16(header, 12)
  const height = uint32(header, 14)
  const width = uint32(header, 18)
  const depth = uint16(header, 22)
  const mode = modes.get(uint16(header, 24))
  if (channels < 1 || channels > maximumChannels)
    throw invalidInput(`A PSD has 1 to ${maximumChannels} channels, and this one says ${channels}`)
  if (depth !== 1 && depth !== 8 && depth !== 16 && depth !== 32)
    throw unsupportedOperation(`PSD files with ${depth} bits for each sample are not supported`)
  if (!mode) throw unsupportedOperation(`PSD color mode ${uint16(header, 24)} is not supported`)
  if ((mode === 'bitmap') !== (depth === 1) || (mode === 'indexed' && depth !== 8))
    throw invalidInput(`A PSD in ${mode} mode cannot have ${depth} bits for each sample`)
  if (channels < colorChannels[mode])
    throw invalidInput(
      `A PSD in ${mode} mode needs ${colorChannels[mode]} channels, not ${channels}`,
    )
  validateImageDimensions(width, height, 1, limits)

  const reader = new SourceReader(source, psdHeaderBytes, 16)
  const modeLength = await readLength(reader, false)
  const modeData = section(source, 'color data', reader.position, modeLength)
  reader.skip(modeLength)
  const resourceLength = await readLength(reader, false)
  const resourceSpan = section(source, 'image resources', reader.position, resourceLength)
  reader.skip(resourceLength)
  const layerLength = await readLength(reader, big)
  const layers = section(source, 'layers', reader.position, layerLength)
  const resources = await readResources(source, resourceSpan, options)
  return {
    width,
    height,
    channels,
    depth,
    mode,
    big,
    modeData,
    resources,
    layers,
    picture: layers.offset + layers.length,
  }
}

/** The bytes of a resource, or nothing when the file has none. */
export async function readResource(
  source: ImageSource,
  file: PsdFile,
  id: number,
  maximum: number,
): Promise<Uint8Array | undefined> {
  const span = file.resources.get(id)
  if (!span?.length) return undefined
  if (span.length > maximum)
    throw limitExceeded(`Image resource ${id} of this PSD has more than ${maximum} bytes`)
  return Uint8Array.from(await readExactly(source, span.offset, span.length))
}
