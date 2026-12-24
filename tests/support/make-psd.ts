import { deflateSync } from 'node:zlib'

const modes = {
  bitmap: 0,
  gray: 1,
  indexed: 2,
  rgb: 3,
  cmyk: 4,
  multichannel: 7,
  duotone: 8,
  lab: 9,
} as const

/** 0 = raw, 1 = PackBits, 2 = ZIP, 3 = ZIP with prediction. */
export type PsdCompression = 0 | 1 | 2 | 3

export interface MadeLayer {
  readonly name: string
  readonly left?: number
  readonly top?: number
  readonly width?: number
  readonly height?: number
  /** The bytes of each channel by its number. -1 is the transparency, -2 the mask. */
  readonly channels?: readonly (readonly [id: number, bytes: Uint8Array, width?: number])[]
  readonly mask?: Uint8Array
  readonly opacity?: number
  readonly blend?: string
  readonly hidden?: boolean
  readonly clipped?: boolean
  readonly blocks?: readonly (readonly [key: string, data: Uint8Array])[]
}

export interface MadePsd {
  readonly big?: boolean
  readonly mode?: keyof typeof modes
  readonly depth?: 1 | 8 | 16 | 32
  readonly width: number
  readonly height: number
  /** The bytes of each channel of the merged picture. */
  readonly planes: readonly Uint8Array[]
  readonly separate?: boolean
  readonly compression?: PsdCompression
  readonly palette?: Uint8Array
  readonly resources?: readonly (readonly [id: number, data: Uint8Array])[]
  readonly layers?: readonly MadeLayer[]
  readonly transparent?: boolean
}

/** A copy of its own, because `slice()` of a `Buffer` shares the memory. */
export const bytes = (...parts: readonly (number | string | Uint8Array)[]): Uint8Array =>
  Uint8Array.from(
    Buffer.concat(
      parts.map((part) =>
        typeof part === 'number'
          ? Uint8Array.of(part)
          : typeof part === 'string'
            ? Buffer.from(part, 'latin1')
            : part,
      ),
    ),
  )

export const u16 = (value: number): Uint8Array => bytes((value >> 8) & 255, value & 255)
export const u32 = (value: number): Uint8Array => bytes(u16(value >>> 16), u16(value & 65_535))
const size = (value: number, big: boolean): Uint8Array =>
  big ? bytes(u32(0), u32(value)) : u32(value)
const block = (data: Uint8Array, big = false): Uint8Array => bytes(size(data.length, big), data)

export const unicode = (text: string): Uint8Array =>
  bytes(u32(text.length), ...Array.from({ length: text.length }, (_, i) => u16(text.charCodeAt(i))))

/** PackBits with a run for equal neighbors and a copy for the rest. */
function packRow(row: Uint8Array): Uint8Array {
  const output: number[] = []
  for (let at = 0; at < row.length; ) {
    let run = 1
    while (run < 128 && at + run < row.length && row[at + run] === row[at]) run++
    if (run > 1) output.push(257 - run, row[at] ?? 0)
    else output.push(0, row[at] ?? 0)
    at += run
  }
  return Uint8Array.from(output)
}

function predict(row: Uint8Array, depth: number): Uint8Array {
  if (depth === 16) {
    const view = new DataView(row.buffer, row.byteOffset, row.length)
    return bytes(
      ...Array.from({ length: row.length / 2 }, (_, i) =>
        u16((view.getUint16(2 * i) - (i ? view.getUint16(2 * i - 2) : 0)) & 65_535),
      ),
    )
  }
  const width = row.length / 4
  const ordered =
    depth === 32 ? row.map((_, i) => row[(i % width) * 4 + Math.floor(i / width)] ?? 0) : row
  return ordered.map((value, i) => value - (i ? (ordered[i - 1] ?? 0) : 0))
}

function pack(
  planes: readonly Uint8Array[],
  rowBytes: number,
  depth: number,
  compression: PsdCompression,
  big: boolean,
  separate = false,
): Uint8Array {
  const rows = planes.flatMap((plane) =>
    Array.from({ length: rowBytes ? plane.length / rowBytes : 0 }, (_, y) =>
      plane.slice(y * rowBytes, (y + 1) * rowBytes),
    ),
  )
  if (compression === 0) return bytes(u16(0), ...rows)
  if (compression === 1) {
    const packed = rows.map(packRow)
    const lengths = packed.map(({ length }) => (big ? u32(length) : u16(length)))
    return bytes(u16(1), ...lengths, ...packed)
  }
  const ready = compression === 3 ? rows.map((row) => predict(row, depth)) : rows
  if (separate) {
    const height = rows.length / planes.length
    return bytes(
      u16(compression),
      ...planes.map((_, i) => deflateSync(bytes(...ready.slice(i * height, (i + 1) * height)))),
    )
  }
  return bytes(u16(compression), deflateSync(bytes(...ready)))
}

const rowBytesOf = (width: number, depth: number): number =>
  depth === 1 ? Math.ceil(width / 8) : (width * depth) / 8

/** Write a PSD or a PSB for a test. */
export function makePsd(options: MadePsd): Uint8Array {
  const { big = false, mode = 'rgb', depth = 8, width, height, planes, layers = [] } = options
  const { compression = 1, palette = new Uint8Array(), resources = [] } = options
  const records: Uint8Array[] = []
  const pixels: Uint8Array[] = []
  for (const layer of layers) {
    const { left = 0, top = 0, width = 0, height = 0, channels = [], blocks = [] } = layer
    const packed = channels.map(([, plane, wide = width]) =>
      pack([plane], rowBytesOf(wide, depth), depth, compression, big),
    )
    const name = Buffer.from(layer.name, 'latin1').subarray(0, 255)
    const paddedName = new Uint8Array(4 * Math.ceil((name.length + 1) / 4))
    paddedName.set(bytes(name.length, name))
    const extra = bytes(
      block(layer.mask ?? new Uint8Array()),
      u32(0),
      paddedName,
      ...blocks.map(([key, data]) =>
        bytes('8BIM', key, block(bytes(data, new Uint8Array(data.length % 2)))),
      ),
    )
    records.push(
      bytes(
        ...[top, left, top + height, left + width].map(u32),
        u16(channels.length),
        ...channels.map(([id], i) => bytes(u16(id & 65_535), size(packed[i]?.length ?? 0, big))),
        `8BIM${layer.blend ?? 'norm'}`,
        layer.opacity ?? 255,
        layer.clipped ? 1 : 0,
        layer.hidden ? 2 : 0,
        0,
        block(extra),
      ),
    )
    pixels.push(...packed)
  }
  const count = options.transparent ? -layers.length : layers.length
  const info = bytes(u16(count & 65_535), ...records, ...pixels)
  // Photoshop keeps the layers of deep pictures in a block of their own.
  const deep = depth > 8
  const layerSection = !layers.length
    ? new Uint8Array()
    : deep
      ? bytes(
          size(0, big),
          u32(0),
          `8BIM${depth === 16 ? 'Lr16' : 'Lr32'}`,
          block(bytes(info, new Uint8Array(-info.length & 3)), big),
        )
      : bytes(block(bytes(info, new Uint8Array(info.length % 2)), big), u32(0))
  return bytes(
    '8BPS',
    u16(big ? 2 : 1),
    new Uint8Array(6),
    u16(planes.length),
    u32(height),
    u32(width),
    u16(depth),
    u16(modes[mode]),
    block(palette),
    block(
      bytes(
        ...resources.map(([id, data]) =>
          bytes('8BIM', u16(id), u16(0), block(data), new Uint8Array(data.length % 2)),
        ),
      ),
    ),
    block(layerSection, big),
    pack(planes, rowBytesOf(width, depth), depth, compression, big, options.separate),
  )
}
