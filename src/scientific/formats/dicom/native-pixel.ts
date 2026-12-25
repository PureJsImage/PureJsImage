import type { AbortOptions } from '../../../abort.ts'
import { throwIfAborted } from '../../../abort.ts'
import { invalidInput, limitExceeded } from '../../../errors.ts'
import type { RasterBlock } from '../../../raster.ts'
import { type ImageSource, readExactly } from '../../../source.ts'
import { expandPairs, placeSamples, ybrToRgb } from './color.ts'
import type { DicomPixelDescription } from './pixel-description.ts'

export interface DicomNativePlaneRead extends AbortOptions {
  readonly frame: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly rowsPerBlock: number
  readonly maxRegionBytes: number
}

export const normalizeStoredSample = (
  allocated: number,
  bitsStored: number,
  signed: boolean,
): number => {
  const mask = bitsStored === 16 ? 0xffff : (1 << bitsStored) - 1
  const masked = allocated & mask
  if (!signed) return masked
  const signBit = 1 << (bitsStored - 1)
  return (masked & signBit) === 0 ? masked : masked | ~mask
}

const writeInt16BE = (output: Uint8Array, offset: number, value: number): void => {
  output[offset] = (value >> 8) & 0xff
  output[offset + 1] = value & 0xff
}

const convertDicomNativeRow = (
  input: Uint8Array,
  output: Uint8Array,
  description: DicomPixelDescription,
): void => {
  if (description.bytesPerSample === 1) {
    if (description.bitsStored === 8) {
      output.set(input)
      return
    }
    for (let index = 0; index < input.byteLength; index += 1) {
      output[index] =
        normalizeStoredSample(
          input[index] ?? 0,
          description.bitsStored,
          description.pixelRepresentation === 'signed',
        ) & 0xff
    }
    return
  }
  const signed = description.pixelRepresentation === 'signed'
  const identity = description.bitsStored === 16
  for (let index = 0; index < input.byteLength; index += 2) {
    const allocated = (input[index] ?? 0) | ((input[index + 1] ?? 0) << 8)
    const sample = identity
      ? signed
        ? (allocated << 16) >> 16
        : allocated
      : normalizeStoredSample(allocated, description.bitsStored, signed)
    writeInt16BE(output, index, sample)
  }
}

interface RowSpan {
  readonly frameOffset: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly rows: number
}

/** Read rows of a color frame as interleaved samples, whatever their layout in the file. */
async function readColorRows(
  source: ImageSource,
  { columns, rows: frameRows, bytesPerSample, layout }: DicomPixelDescription,
  { frameOffset, x, y, width, rows }: RowSpan,
  options: Readonly<AbortOptions>,
): Promise<Uint8Array> {
  const pixels = new Uint8Array(width * rows * 3 * bytesPerSample)
  if (layout === 'planes') {
    const planeBytes = columns * frameRows * bytesPerSample
    const start = frameOffset + (y * columns + x) * bytesPerSample
    for (let sample = 0; sample < 3; sample++) {
      const length = width * rows * bytesPerSample
      const plane = await readExactly(source, start + sample * planeBytes, length, options)
      placeSamples(plane, pixels, sample, bytesPerSample)
    }
    return pixels
  }
  // A pair of pixels has 4 bytes. A region can start or end in the middle of a pair.
  const first = x - (x % 2)
  const length = (width + x - first + 1) & ~1
  const start = frameOffset + (y * columns + first) * 2
  const pairs = await readExactly(source, start, length * rows * 2, options)
  if (length === width) {
    expandPairs(pairs, pixels)
    return pixels
  }
  const whole = new Uint8Array(length * 3)
  for (let row = 0; row < rows; row++) {
    expandPairs(pairs.subarray(row * length * 2, (row + 1) * length * 2), whole)
    pixels.set(whole.subarray((x - first) * 3, (x - first + width) * 3), row * width * 3)
  }
  return pixels
}

export async function* readDicomNativePlane(
  source: ImageSource,
  description: DicomPixelDescription,
  request: Readonly<DicomNativePlaneRead>,
): AsyncIterable<RasterBlock> {
  throwIfAborted(request.signal)
  if (
    !Number.isSafeInteger(request.frame) ||
    request.frame < 0 ||
    request.frame >= description.numberOfFrames
  ) {
    throw invalidInput('DICOM frame index is outside the instance')
  }
  const { samplesPerPixel, layout, ybr } = description
  const pixelBytes = samplesPerPixel * description.bytesPerSample
  const rowBytes = description.columns * pixelBytes
  const selectedRowBytes = request.width * pixelBytes
  if (selectedRowBytes > request.maxRegionBytes) {
    throw limitExceeded('DICOM selected row exceeds maxDecodedFrameBytes')
  }
  const blockRows = Math.max(
    1,
    Math.min(request.rowsPerBlock, Math.floor(request.maxRegionBytes / selectedRowBytes)),
  )
  const format = Object.freeze({
    sampleType: description.sampleType,
    channels: samplesPerPixel,
    planar: false,
  })
  const frameOffset = description.pixelDataOffset + request.frame * description.frameBytes
  const readOptions = request.signal === undefined ? {} : { signal: request.signal }
  for (let localY = 0; localY < request.height; localY += blockRows) {
    throwIfAborted(request.signal)
    const height = Math.min(blockRows, request.height - localY)
    const output = new Uint8Array(selectedRowBytes * height)
    const start = frameOffset + (request.y + localY) * rowBytes + request.x * pixelBytes
    // Complete rows are contiguous. Limit each extra input buffer to 64 KiB or a single row.
    const rows = selectedRowBytes === rowBytes ? Math.max(1, Math.floor(65536 / rowBytes)) : 1
    for (let row = 0; row < height; row += rows) {
      const count = Math.min(rows, height - row)
      const length = count * selectedRowBytes
      const packed =
        layout === 'pixels'
          ? await readExactly(source, start + row * rowBytes, length, readOptions)
          : await readColorRows(
              source,
              description,
              {
                frameOffset,
                x: request.x,
                y: request.y + localY + row,
                width: request.width,
                rows: count,
              },
              readOptions,
            )
      const offset = row * selectedRowBytes
      const converted = output.subarray(offset, offset + length)
      convertDicomNativeRow(packed, converted, description)
      if (ybr) ybrToRgb(converted)
    }
    yield Object.freeze({
      x: request.x,
      y: request.y + localY,
      width: request.width,
      height,
      stride: selectedRowBytes,
      format,
      data: output,
    })
  }
}
