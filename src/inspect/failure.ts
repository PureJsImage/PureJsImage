import { ImageError } from '../errors.ts'
import type { Discovery } from './discover.ts'

// Reader messages can include filenames or arbitrary data. Report only known constraint names.
function limitMessage(error: ImageError, state: Discovery) {
  const field = error.message.match(/\b(maxInputBytes|maxPixels|maxDecodedBytes) is \d+$/u)?.[1]
  if (field === 'maxInputBytes' || field === 'maxPixels' || field === 'maxDecodedBytes')
    return `The image exceeds ${field} (${state.limits[field]}). Use a smaller source or raise ${field} in limits.`
  if (
    state.selected?.id === 'purejsimage/codecs/jpegxl' &&
    error.message.includes('maxCodestreamBytes')
  )
    return 'The JPEG XL codestream exceeds 256 MiB. Use a smaller file or the JPEG XL API with an explicit maxCodestreamBytes.'
  const fixed = error.message.match(/exceeds (maxWidth|maxHeight|maxFrames) (\d+)$/u)
  if (fixed)
    return `The image exceeds ${fixed[1]} (${fixed[2]}). Use a smaller source or a shorter animation.`
  if (state.selected?.id === 'purejsimage/ptu')
    return 'Opening PTU indexes every record. Review maxMetadataBytes and maxMetadataReads in "limits", or choose a smaller input.'
  if (error.message.startsWith('Measurement metadata')) {
    const key = error.message.includes('read count') ? 'maxMetadataReads' : 'maxMetadataBytes'
    return `Reading the header exceeds ${key} (${state.limits[key]}). Specify a reader or raise ${key} in limits.`
  }
  return 'The reader reached its size or work limit. Try a smaller source or choose a reader explicitly.'
}

export function failure(error: unknown, state: Discovery) {
  const recognized = state.recognized
  if (recognized?.registeredFormat === 'heif')
    return {
      status: 'recognized',
      code: 'EXPLICIT_OPT_IN',
      message:
        'HEIF/HEIC requires a separate experimental codec and an explicit licensing decision.',
    } as const
  if (!(error instanceof ImageError))
    return {
      status: 'unreadable',
      code: 'READ_FAILED',
      message: 'Could not read the input. Check access and retry.',
    } as const
  if (error.code === 'LIMIT_EXCEEDED')
    return {
      status: 'limit-exceeded',
      code: error.code,
      message: limitMessage(error, state),
    } as const
  if (/ambiguous|multiple .*companion/iu.test(error.message)) {
    if (/companion|sibling/iu.test(error.message))
      return {
        status: 'ambiguous',
        code: 'MULTIPLE_COMPANIONS',
        message: 'Select exactly one matching companion in the same folder.',
      } as const
    return {
      status: 'ambiguous',
      code: 'CHOOSE_READER',
      message: 'Choose one of the candidate readers explicitly with "reader".',
    } as const
  }
  if (
    /companion.*(?:missing|required|not found)|(?:missing|requires).*companion|missing.*\.ibd|unresolved external OME-TIFF/iu.test(
      error.message,
    )
  ) {
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message:
        state.selected?.id === 'purejsimage/imzml'
          ? 'Supply the same-stem .ibd file containing the matching UUID.'
          : state.selected?.id === 'purejsimage/ome-tiff'
            ? 'Select the other OME-TIFF files referenced by the image metadata.'
            : 'Add the required companion in the same folder and inspect again.',
    } as const
  }
  if (/^Symbolic links cannot supply/u.test(error.message))
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message: 'A companion file is a symbolic link. Put the real file in the same folder.',
    } as const
  if (/^Zarr metadata .+ is missing$/u.test(error.message))
    return {
      status: 'missing-companion',
      code: 'MISSING_COMPANION',
      message:
        'The store metadata names an array that was not found. Select the whole store folder.',
    } as const
  if (state.missing)
    return { status: 'unsupported', code: 'UNKNOWN_FORMAT', message: state.missing } as const
  if (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'UNSUPPORTED_FORMAT') {
    if (state.selected)
      return {
        status: 'unsupported',
        code: 'UNSUPPORTED_PROFILE',
        message: 'This reader cannot open the selected layout.',
      } as const
    if (recognized && !recognized.malformedMessage)
      return {
        status: 'recognized',
        code: 'SIGNATURE_ONLY',
        message: 'The header is recognized. No reader confirmed this profile.',
      } as const
    if (!recognized)
      return {
        status: 'unsupported',
        code: 'UNKNOWN_FORMAT',
        message:
          'No reader confirmed this input. Supply its original name, companions or a reader.',
      } as const
  }
  if (error.code === 'TRUNCATED_INPUT')
    return {
      status: 'malformed',
      code: error.code,
      message: 'The file is cut off. It ends before the data that it declares. Copy it again.',
    } as const
  return {
    status: 'malformed',
    code: 'INVALID_INPUT',
    message: 'The file is incomplete or inconsistent with the selected format.',
  } as const
}
