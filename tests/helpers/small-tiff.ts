import { deflateSync } from 'node:zlib'

export interface SmallTiff {
  readonly width: number
  readonly height: number
  readonly channels?: number
  readonly bytesPerSample: 1 | 2 | 4 | 8
  /** 1 unsigned, 2 signed, 3 floating point. */
  readonly sampleFormat?: 1 | 2 | 3
  readonly littleEndian?: boolean
  readonly planar?: boolean
  /** Rows of one strip. Defaults to one strip for the complete picture. */
  readonly rowsPerStrip?: number
  readonly tile?: readonly [width: number, height: number]
  readonly deflate?: boolean
  /** The EXIF number for a picture that is stored turned or mirrored. */
  readonly orientation?: number
  /** Extra bytes between two strips or tiles. */
  readonly gap?: number
  /** Big-endian interleaved samples to store. Defaults to `smallTiffSamples`. */
  readonly samples?: Uint8Array
}

/** Samples in big-endian order, interleaved. Every byte differs from its neighbours. */
export function smallTiffSamples({ width, height, channels = 1, bytesPerSample }: SmallTiff) {
  const samples = new Uint8Array(width * height * channels * bytesPerSample)
  for (let i = 0; i < samples.length; i++) samples[i] = (i * 37 + (i >> 8) * 11) & 63
  return samples
}

export function smallTiff(options: SmallTiff): Uint8Array {
  const { width, height, channels = 1, bytesPerSample, sampleFormat = 1, gap = 0 } = options
  const { littleEndian = true, planar = false, rowsPerStrip = height, tile, deflate } = options
  const { orientation = 1 } = options
  const { samples = smallTiffSamples(options) } = options
  const [partWidth, partHeight] = tile ?? [width, rowsPerStrip]
  const planes = planar ? channels : 1
  const each = planar ? 1 : channels
  const parts: Uint8Array[] = []
  for (let plane = 0; plane < planes; plane++)
    for (let top = 0; top < height; top += partHeight)
      for (let left = 0; left < width; left += partWidth) {
        const rows = tile ? partHeight : Math.min(partHeight, height - top)
        const part = new Uint8Array(partWidth * rows * each * bytesPerSample)
        for (let y = 0; y < Math.min(rows, height - top); y++)
          for (let x = 0; x < Math.min(partWidth, width - left); x++)
            for (let sample = 0; sample < each; sample++) {
              const from = ((top + y) * width + left + x) * channels + plane + sample
              const to = (y * partWidth + x) * each + sample
              for (let byte = 0; byte < bytesPerSample; byte++)
                part[to * bytesPerSample + (littleEndian ? bytesPerSample - 1 - byte : byte)] =
                  samples[from * bytesPerSample + byte] ?? 0
            }
        parts.push(deflate ? deflateSync(part) : part)
      }
  const offsets: number[] = []
  let end = 8
  for (const part of parts) {
    offsets.push(end)
    end += part.length + gap
  }
  const long = 4
  const short = 3
  const entries: readonly (readonly [tag: number, type: 3 | 4, values: readonly number[]])[] = [
    [256, long, [width]],
    [257, long, [height]],
    [258, short, Array(channels).fill(bytesPerSample * 8)],
    [259, short, [deflate ? 8 : 1]],
    [262, short, [1]],
    ...(tile ? [] : [[273, long, offsets] as const]),
    ...(orientation === 1 ? [] : [[274, short, [orientation]] as const]),
    [277, short, [channels]],
    ...(tile
      ? []
      : [[278, long, [rowsPerStrip]] as const, [279, long, parts.map((p) => p.length)] as const]),
    [284, short, [planar ? 2 : 1]],
    ...(tile
      ? [
          [322, long, [partWidth]] as const,
          [323, long, [partHeight]] as const,
          [324, long, offsets] as const,
          [325, long, parts.map((p) => p.length)] as const,
        ]
      : []),
    [339, short, Array(channels).fill(sampleFormat)],
  ]
  const directory = end + (end & 1)
  let extra = directory + 6 + entries.length * 12
  const sizeOf = (type: 3 | 4, count: number) => count * (type === short ? 2 : 4)
  const total = entries.reduce((sum, [, type, { length }]) => {
    const bytes = sizeOf(type, length)
    return sum + (bytes > 4 ? bytes : 0)
  }, extra)
  const file = new Uint8Array(total)
  const view = new DataView(file.buffer)
  file.set(littleEndian ? [0x49, 0x49] : [0x4d, 0x4d])
  view.setUint16(2, 42, littleEndian)
  view.setUint32(4, directory, littleEndian)
  for (const [i, part] of parts.entries()) file.set(part, offsets[i])
  view.setUint16(directory, entries.length, littleEndian)
  for (const [i, [tag, type, values]] of entries.entries()) {
    const at = directory + 2 + i * 12
    view.setUint16(at, tag, littleEndian)
    view.setUint16(at + 2, type, littleEndian)
    view.setUint32(at + 4, values.length, littleEndian)
    const bytes = sizeOf(type, values.length)
    let to = at + 8
    if (bytes > 4) {
      view.setUint32(to, extra, littleEndian)
      to = extra
      extra += bytes
    }
    for (const value of values) {
      if (type === short) view.setUint16(to, value, littleEndian)
      else view.setUint32(to, value, littleEndian)
      to += type === short ? 2 : 4
    }
  }
  return file
}
