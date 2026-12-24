import { inspectJpegCodestream } from '../../../codecs/jpeg-codestream.ts'
import { decodeJpegLosslessFrame } from '../../../codecs/jpeg-lossless.ts'
import { HtDecoder } from '../../../codecs/jpeg2000-ht.ts'
import { decodeJpeg2000NativeFrame } from '../../../codecs/jpeg2000-native.ts'
import { invalidInput, unsupportedOperation } from '../../../errors.ts'
import { resolveLimits } from '../../../limits.ts'
import { MemorySource } from '../../../source.ts'
import { ybrToRgb } from './color.ts'
import type { DicomLimits } from './limits.ts'
import type { DicomPixelDescription } from './pixel-description.ts'

export const jpegLimits = (limits: Readonly<DicomLimits>) =>
  resolveLimits({
    maxWidth: limits.maxColumns,
    maxHeight: limits.maxRows,
    maxInputBytes: limits.maxEncodedFrameBytes,
    maxDecodedBytes: limits.maxDecodedFrameBytes,
    maxFrames: 1,
  })

export const requireDicomJpegCodestream = (
  encoded: Uint8Array,
  options: {
    readonly sofMarker: number
    readonly label: string
    readonly columns: number
    readonly rows: number
    readonly precision?: number
    readonly componentCount?: number
  },
): {
  readonly inspection: ReturnType<typeof inspectJpegCodestream>
  readonly codestream: Uint8Array
} => {
  const inspection = inspectJpegCodestream(encoded)
  if (inspection.sofMarker !== options.sofMarker) {
    throw invalidInput(
      options.sofMarker === 0xc0
        ? `${options.label} requires SOF0`
        : `${options.label} requires SOF3`,
    )
  }
  if (inspection.componentCount !== (options.componentCount ?? 1)) {
    throw invalidInput(
      options.componentCount === 3
        ? `${options.label} requires exactly three components`
        : `${options.label} requires exactly one component`,
    )
  }
  if (inspection.width !== options.columns || inspection.height !== options.rows) {
    throw invalidInput(
      `${options.label} ${inspection.width}x${inspection.height} does not match ${options.columns}x${options.rows}`,
    )
  }
  if (options.precision !== undefined && inspection.precision !== options.precision) {
    throw invalidInput(
      `${options.label} precision ${inspection.precision} does not match Bits Stored ${options.precision}`,
    )
  }
  const eoiEnd = inspection.eoiOffset + 2
  if (inspection.trailingByteCount === 0) {
    return {
      inspection,
      codestream: encoded.byteLength === eoiEnd ? encoded : encoded.subarray(0, eoiEnd),
    }
  }
  if (inspection.trailingByteCount === 1 && encoded[eoiEnd] === 0) {
    return { inspection, codestream: encoded.subarray(0, eoiEnd) }
  }
  throw invalidInput(`${options.label} contains invalid bytes after EOI`)
}

const requireDicomJpeg2000Padding = (encoded: Uint8Array, consumedBytes: number): void => {
  if (consumedBytes === encoded.byteLength) return
  const pad = encoded[consumedBytes]
  // PS3.5 A.4 pads with 0. Some writers use the fill byte of JPEG files.
  if (
    consumedBytes === encoded.byteLength - 1 &&
    (consumedBytes & 1) === 1 &&
    (pad === 0 || pad === 0xff)
  ) {
    return
  }
  throw invalidInput('DICOM JPEG 2000 contains invalid bytes after EOC')
}

const storedBitMask = (bitsStored: number, bitsAllocated: 8 | 16): number => {
  if (bitsStored === bitsAllocated) return bitsAllocated === 8 ? 0xff : 0xffff
  return (1 << bitsStored) - 1
}

const losslessJ2k = ({ encoding }: DicomPixelDescription): boolean =>
  encoding === 'jpeg2000-lossless' ||
  encoding === 'htj2k-lossless' ||
  encoding === 'htj2k-lossless-rpcl'

const checkPrecision = (precision: number, description: DicomPixelDescription): void => {
  if (precision === description.bitsStored) return
  // Archives that repack images often code all allocated bits.
  if (precision === description.bitsAllocated) return
  throw invalidInput(
    `DICOM compressed precision ${precision} does not match Bits Stored ${description.bitsStored}`,
  )
}

const losslessCodec = (description: DicomPixelDescription): boolean =>
  description.encoding === 'jpeg-lossless-sv1' || losslessJ2k(description)

/** A lossy codec can go a little past the stored bits. Such a sample gets the nearest number. */
const limitCodecSamples = (
  samplesLittleEndian: Uint8Array,
  { bitsStored, bytesPerSample, pixelRepresentation }: DicomPixelDescription,
): Uint8Array => {
  const signed = pixelRepresentation === 'signed'
  const least = signed ? -(2 ** (bitsStored - 1)) : 0
  const most = least + 2 ** bitsStored - 1
  const output = new Uint8Array(samplesLittleEndian.byteLength)
  const shift = 32 - bytesPerSample * 8
  for (let index = 0; index < output.length; index += bytesPerSample) {
    const bits =
      (samplesLittleEndian[index] ?? 0) |
      (bytesPerSample === 2 ? (samplesLittleEndian[index + 1] ?? 0) << 8 : 0)
    const value = signed ? (bits << shift) >> shift : bits
    const limited = value < least ? least : value > most ? most : value
    output[index] = limited & 0xff
    if (bytesPerSample === 2) output[index + 1] = (limited >> 8) & 0xff
  }
  return output
}

export const packDicomCodecSamples = (
  samplesLittleEndian: Uint8Array,
  precision: number,
  description: DicomPixelDescription,
): Uint8Array => {
  checkPrecision(precision, description)
  const sourceBytes = precision <= 8 ? 1 : 2
  const sampleCount = description.rows * description.columns * description.samplesPerPixel
  if (samplesLittleEndian.byteLength !== sampleCount * sourceBytes) {
    throw invalidInput('DICOM compressed frame sample count does not match Rows and Columns')
  }
  if (precision > description.bitsStored && !losslessCodec(description))
    return limitCodecSamples(samplesLittleEndian, description)
  // The unused bits of a lossless sample are masked away.
  const mask = storedBitMask(description.bitsStored, description.bitsAllocated)
  if (description.bytesPerSample === 1) {
    if (sourceBytes !== 1) {
      throw invalidInput('DICOM compressed precision exceeds Bits Allocated')
    }
    if (mask === 0xff) return samplesLittleEndian
    const output = new Uint8Array(sampleCount)
    for (let index = 0; index < sampleCount; index += 1) {
      output[index] = (samplesLittleEndian[index] ?? 0) & mask
    }
    return output
  }
  const output = new Uint8Array(description.frameBytes)
  if (sourceBytes === 1) {
    for (let index = 0; index < sampleCount; index += 1) {
      const code = (samplesLittleEndian[index] ?? 0) & mask
      output[index * 2] = code & 0xff
      output[index * 2 + 1] = (code >> 8) & 0xff
    }
    return output
  }
  for (let index = 0; index < sampleCount; index += 1) {
    const code =
      ((samplesLittleEndian[index * 2] ?? 0) | ((samplesLittleEndian[index * 2 + 1] ?? 0) << 8)) &
      mask
    output[index * 2] = code & 0xff
    output[index * 2 + 1] = (code >> 8) & 0xff
  }
  return output
}

/** What a JPEG file itself says about its color. */
const jpegColorMarkers = (codestream: Uint8Array) => {
  const text = (start: number, length: number) =>
    String.fromCharCode(...codestream.subarray(start, start + length))
  let jfif = false
  let adobe: number | undefined
  // The codestream was checked before, so every segment is complete.
  for (let offset = 2; offset + 4 <= codestream.length; ) {
    if (codestream[offset + 1] === 0xff) {
      offset++
      continue
    }
    const marker = codestream[offset + 1] ?? 0
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const data = offset + 4
    const length = (codestream[offset + 2] ?? 0) * 256 + (codestream[offset + 3] ?? 0)
    if (marker === 0xe0 && text(data, 5) === 'JFIF\0') jfif = true
    if (marker === 0xee && length >= 14 && text(data, 5) === 'Adobe') adobe = codestream[data + 11]
    if (marker === 0xc0) {
      const ids = [6, 9, 12].map((at) => String.fromCharCode(codestream[data + at] ?? 0)).join('')
      return { jfif, adobe, rgbNames: ids === 'RGB' || ids === 'rgb' }
    }
    offset += 2 + length
  }
  return { jfif, adobe, rgbNames: false }
}

/**
 * How to read the color of a JPEG frame. The photometric interpretation decides (PS3.5 8.2.1). An
 * RGB image whose JPEG file says that it holds YCbCr, and components that are named R, G and B, are
 * the two known mistakes of writers.
 */
const jpegColorOf = (codestream: Uint8Array, description: DicomPixelDescription) => {
  const { jfif, adobe, rgbNames } = jpegColorMarkers(codestream)
  const ybr = !rgbNames && (description.ybr || (adobe === undefined ? jfif : adobe === 1))
  // The decoder follows an Adobe marker before its option.
  return { transform: ybr ? (1 as const) : (0 as const), after: ybr && adobe === 0 }
}

export const decodeDicomJpegBaselineFrame = async (
  encoded: Uint8Array,
  description: DicomPixelDescription,
  limits: Readonly<DicomLimits>,
): Promise<Uint8Array> => {
  const channels = description.samplesPerPixel
  const { codestream: trimmed } = requireDicomJpegCodestream(encoded, {
    sofMarker: 0xc0,
    label: 'DICOM JPEG Baseline',
    columns: description.columns,
    rows: description.rows,
    precision: 8,
    componentCount: channels,
  })
  if (description.bitsAllocated !== 8 || description.bitsStored !== 8) {
    throw unsupportedOperation('DICOM JPEG Baseline requires 8-bit stored samples')
  }
  if (description.pixelRepresentation !== 'unsigned') {
    throw unsupportedOperation('DICOM JPEG Baseline signed samples are unsupported')
  }
  const color = channels === 3 ? jpegColorOf(trimmed, description) : undefined
  const { createJpegDecoder } = await import('../../../codecs/jpeg-decode.ts')
  const decoder = await createJpegDecoder(new MemorySource(trimmed), jpegLimits(limits), {
    preserveIcc: true,
    ...(color ? { pdfColorTransform: color.transform } : {}),
  })
  if (decoder.width !== description.columns || decoder.height !== description.rows) {
    throw invalidInput(
      `DICOM JPEG Baseline ${decoder.width}x${decoder.height} does not match ${description.columns}x${description.rows}`,
    )
  }
  const { pixelFormat } = decoder
  if (pixelFormat !== 'rgb8' && (color || pixelFormat !== 'gray8')) {
    throw unsupportedOperation(`DICOM JPEG Baseline pixel format ${pixelFormat} is unsupported`)
  }
  const native = new Uint8Array(description.frameBytes)
  const step = pixelFormat === 'gray8' ? 1 : 3
  for await (const block of decoder.decode({
    x: 0,
    y: 0,
    width: description.columns,
    height: description.rows,
  })) {
    if (block.format !== pixelFormat) {
      throw invalidInput('DICOM JPEG Baseline changed pixel format')
    }
    for (let row = 0; row < block.height; row += 1) {
      const outputRow = ((block.y + row) * description.columns + block.x) * channels
      const sourceRow = row * block.stride
      if (step === channels) {
        native.set(block.data.subarray(sourceRow, sourceRow + block.width * step), outputRow)
        continue
      }
      for (let column = 0; column < block.width; column += 1) {
        native[outputRow + column] = block.data[sourceRow + column * step] ?? 0
      }
    }
  }
  if (color?.after) ybrToRgb(native)
  return native
}

export const decodeDicomJpegLosslessFrame = (
  encoded: Uint8Array,
  description: DicomPixelDescription,
  limits: Readonly<DicomLimits>,
): Uint8Array => {
  const channels = description.samplesPerPixel
  const { codestream, inspection } = requireDicomJpegCodestream(encoded, {
    sofMarker: 0xc3,
    label: 'DICOM JPEG Lossless',
    columns: description.columns,
    rows: description.rows,
    componentCount: channels,
  })
  checkPrecision(inspection.precision, description)
  // Some 12-bit files labelled SV1 carry 16-bit samples with predictor 6.
  const wide = inspection.precision === 16 && description.bitsStored === 12
  const decoded = decodeJpegLosslessFrame(
    codestream,
    {
      requiredSelection: wide ? [1, 6] : 1,
      requiredPointTransform: 0,
      limits: {
        expectedWidth: description.columns * channels,
        expectedHeight: description.rows,
        maxWidth: limits.maxColumns * channels,
        maxHeight: limits.maxRows,
        maxEncodedBytes: limits.maxEncodedFrameBytes,
        maxDecodedBytes: limits.maxDecodedFrameBytes,
      },
    },
    channels,
  )
  return packDicomCodecSamples(decoded.samplesLittleEndian, decoded.precision, description)
}

export const decodeDicomJpeg2000Frame = (
  encoded: Uint8Array,
  description: DicomPixelDescription,
  limits: Readonly<DicomLimits>,
  /** Called when a frame of a lossless transfer syntax lost bits of its samples. */
  onShortened?: () => void,
): Uint8Array => {
  const ht = description.encoding.startsWith('htj2k')
  const decoded = decodeJpeg2000NativeFrame(encoded, {
    components: description.samplesPerPixel,
    ...(ht
      ? {
          requireHt:
            description.encoding === 'htj2k-lossless-rpcl' ? ('rpcl' as const) : ('ht' as const),
        }
      : {}),
    ...jpegLimits(limits),
    allowTrailingBytes: true,
    findShortened: description.encoding === 'jpeg2000-lossless',
    Ht: HtDecoder,
  })
  requireDicomJpeg2000Padding(encoded, decoded.consumedBytes)
  if (decoded.width !== description.columns || decoded.height !== description.rows) {
    throw invalidInput(
      `DICOM JPEG 2000 ${decoded.width}x${decoded.height} does not match ${description.columns}x${description.rows}`,
    )
  }
  if (decoded.signed !== (description.pixelRepresentation === 'signed')) {
    throw invalidInput('DICOM JPEG 2000 signedness does not match Pixel Representation')
  }
  if (losslessJ2k(description)) {
    if (!decoded.reversibleTransform) {
      throw invalidInput(
        'DICOM JPEG 2000 Lossless transfer syntax contains an irreversible component transform',
      )
    }
    if (!decoded.unquantized) {
      throw invalidInput('DICOM JPEG 2000 Lossless transfer syntax contains a quantized codestream')
    }
    // Files that were made smaller after all exist, and pydicom and other readers open them.
    if (decoded.shortened) onShortened?.()
    if (!decoded.bitPreserving && description.encoding !== 'jpeg2000-lossless') {
      throw invalidInput(
        'DICOM HTJ2K Lossless transfer syntax contains a rate-truncated codestream',
      )
    }
  }
  return packDicomCodecSamples(decoded.samplesLittleEndian, decoded.precision, description)
}
