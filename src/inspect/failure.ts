import { ImageError } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { requiresOptIn } from '../input-format.ts'
import type { Discovery } from './discover.ts'

/** Text of the file on one line, without marks that change the direction of the text around it. */
export const oneLine = (text: string) => text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()

// The message of a reader can include arbitrary data. A limit is reported by its known name only.
function limitMessage(error: ImageError, state: Discovery) {
  const { limit, allowed, required, unit } = error.details ?? {}
  if (limit && required && Object.hasOwn(state.limits, limit))
    return `Image needs ${required} ${unit}. Raise ${limit} (${allowed}).`
  const message = state.limitMessage?.(error.message)
  if (message) return message
  const fixed = error.message.match(/exceeds (maxWidth|maxHeight|maxFrames) (\d+)$/u)
  if (fixed)
    return `The image exceeds ${fixed[1]} (${fixed[2]}). Use a smaller source or a shorter animation.`
  if (state.selected?.id === 'purejsimage/ptu')
    return 'Opening PTU indexes every record. Review maxMetadataBytes and maxMetadataReads in "limits", or choose a smaller input.'
  if (error.message.startsWith('Measurement metadata')) {
    const key = error.message.includes('read count') ? 'maxMetadataReads' : 'maxMetadataBytes'
    if (state.recognized?.registeredFormat === 'png')
      return `Reading the PNG header exceeds ${key} (${state.limits[key]}). Raise ${key} in limits.`
    return `Reading the header exceeds ${key} (${state.limits[key]}). Specify a reader or raise ${key} in limits.`
  }
  return 'The reader reached its size or work limit. Try a smaller source or choose a reader explicitly.'
}

const longestReason = 240

/**
 * What the reader says about the file, as one short line. It can quote text of the file, so it holds
 * no control characters and no marks that change the direction of the text around it.
 */
function reasonOf({ message }: ImageError) {
  const line = oneLine(message.slice(0, 4 * longestReason)).replace(/\.$/u, '')
  const letters = [...line]
  const short =
    letters.length > longestReason ? `${letters.slice(0, longestReason - 1).join('')}…` : line
  return short && ` Reason: ${short}.`
}

export function failure(error: unknown, state: Discovery) {
  checkHost(error)
  const { recognized, selected } = state
  if (requiresOptIn(recognized?.registeredFormat))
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
      ...(error.details && { details: error.details }),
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
        selected?.id === 'purejsimage/imzml'
          ? 'Supply the same-stem .ibd file containing the matching UUID.'
          : selected?.id === 'purejsimage/ome-tiff'
            ? 'Select the other OME-TIFF files referenced by the image metadata.'
            : selected?.id === 'purejsimage/envi'
              ? 'Add the matching .hdr or data file in the same folder, or inspect without "reader" if this is another format.'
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
  if (state.stray?.message && !selected && error.code === 'UNSUPPORTED_FORMAT')
    return {
      status: 'unsupported',
      code: 'UNKNOWN_FORMAT',
      message: state.stray.message,
      details: { input: state.stray.input },
    } as const
  if (state.missing)
    return { status: 'unsupported', code: 'UNKNOWN_FORMAT', message: state.missing } as const
  if (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'UNSUPPORTED_FORMAT') {
    if (selected)
      return {
        status: 'unsupported',
        code: 'UNSUPPORTED_PROFILE',
        message: `This reader cannot open the selected layout.${reasonOf(error)}`,
      } as const
    if (recognized && !recognized.malformedMessage)
      return {
        status: 'recognized',
        code: 'SIGNATURE_ONLY',
        ...(recognized.name === 'SVG' && { details: { input: 'svg' as const } }),
        message:
          state.signatureMessage ?? 'The header is recognized. No reader confirmed this profile.',
      } as const
    if (!recognized)
      return {
        status: 'unsupported',
        code: 'UNKNOWN_FORMAT',
        details: { input: state.stray?.input ?? 'unknown' },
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
    message: `The file is incomplete or inconsistent with the selected format.${reasonOf(error)}`,
  } as const
}
