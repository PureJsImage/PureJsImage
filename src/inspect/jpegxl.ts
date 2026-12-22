import {
  colorTableBytes,
  usesNativeDecoder,
  usesSequenceDecoder,
} from '../codecs/jpegxl-codec-decoder.ts'
import type { JpegXlInspectionMetadata } from '../codecs/jpegxl-decode.ts'
import { type InspectJpegXlOptions, inspectJpegXlHeader } from '../codecs/jpegxl-inspect.ts'
import { jpegXlSequenceFrameStorage } from '../codecs/jpegxl-limits.ts'
import { estimateJpegXlVarDctWorkingMemory } from '../codecs/jpegxl-vardct-memory.ts'
import type { ImageSource } from '../source.ts'
import type { PhotoMetadata } from './discover.ts'

/** Check the same sRGB decoder and all frames required even when selecting frame zero. */
function decoderBytes(header: JpegXlInspectionMetadata, jpegDerived: boolean) {
  const { frame, frames } = header
  if (usesNativeDecoder(frame)) return 0
  const color = colorTableBytes(frame, { colorOutput: 'srgb' })
  if (usesSequenceDecoder(header)) {
    let minimum = 0
    for (const current of frames) {
      if (current.isPreview) continue
      const { retained, filters, reconstruction } = jpegXlSequenceFrameStorage(current, false)
      const compressed = current.sections.reduce((sum, section) => sum + section.length, 0)
      minimum = Math.max(minimum, retained + Math.max(1, filters, reconstruction, compressed))
      if (current.frameType === 'regular' && ((current.duration ?? 0) > 0 || current.isLast)) break
    }
    return color + minimum
  }
  if (frame.encoding === 'vardct' && !jpegDerived) {
    let dependencies = 0
    for (const current of frames) {
      if (current.isPreview || current === frame) continue
      for (const section of current.sections) dependencies += section.length
    }
    return color + Number(estimateJpegXlVarDctWorkingMemory(frame, dependencies).requiredBytes)
  }
  return color
}

export async function jpegXlMetadata(
  source: ImageSource,
  options: InspectJpegXlOptions,
): Promise<PhotoMetadata> {
  const { info, header } = await inspectJpegXlHeader(source, options)
  const native = info.unsupportedFeatures.some((reason) =>
    reason.includes('native channel extraction'),
  )
  return {
    format: 'jpegxl',
    mimeType: 'image/jxl',
    width: info.width,
    height: info.height,
    bitDepth: info.bitDepth,
    sampleFormat: header.frame.sampleFormat,
    orientation: info.orientation,
    hasAlpha: info.alpha !== 'none',
    channels: info.colorChannels + info.extraChannels,
    frames: info.frameCount,
    ...(info.boxes.some(({ type }) => type === 'jhgm') ? { auxiliaryImages: 1 } : {}),
    animation: info.animation,
    decodedBytes: info.resourceEstimates.nativeSampleBytes,
    decoderBytes: decoderBytes(header, info.jpegReconstruction === 'metadata-valid'),
    ...(native
      ? { unsupportedPreview: 'Use the JPEG XL native channel API for this sample layout.' }
      : info.alphaChannels > 1
        ? { unsupportedPreview: 'Select an alphaChannel with the JPEG XL codec.' }
        : /^(pq|hlg)-/u.test(info.encodedColor)
          ? {
              unsupportedPreview:
                'Choose hdrOutput explicitly with the JPEG XL codec for this HDR image.',
            }
          : {}),
  }
}
