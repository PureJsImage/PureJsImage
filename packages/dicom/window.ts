import { ImageError } from 'purejsimage'
import type { DicomWindow } from './tags.ts'

/** The values that become black and white, as part 3 of the DICOM standard says in C.11.2.1.2. */
export function rangeOf({ center, width, function: shape = 'LINEAR' }: DicomWindow) {
  const least = shape === 'LINEAR' ? 1 : 0
  if (!Number.isFinite(center) || !Number.isFinite(width) || width < least || width === 0)
    throw new ImageError(
      'INVALID_INPUT',
      `Set "window" to { center, width } with a width of at least 1, such as { center: 40, width: 400 }.`,
    )
  const black = center - width / 2
  const white = center + width / 2 - least
  // A width of 1 is a step from black to white.
  return [black, Math.max(white, black + 1e-6 * Math.max(1, Math.abs(black)))] as const
}
