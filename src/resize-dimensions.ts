import { invalidInput } from './errors.ts'
import type { ResizeOptions } from './pipeline.ts'

// A rounded scale can put a half-pixel tie just below the midpoint, e.g.
// 11 * (15 / 22). Use the same tie rule for the canvas and its content.
export const scaledDimension = (size: number, scale: number): number => {
  const scaled = size * scale
  return Math.max(1, Math.round(scaled + Number.EPSILON * scaled))
}

export const calculateResizeDimensions = (
  width: number,
  height: number,
  options: ResizeOptions,
): { width: number; height: number } => {
  const { width: w, height: h, fit = 'cover', withoutEnlargement, withoutReduction } = options
  const limit = (factor: number) =>
    (withoutEnlargement && factor > 1) || (withoutReduction && factor < 1) ? 1 : factor
  if (w !== undefined && h !== undefined) {
    if (fit === 'cover' || fit === 'fill' || fit === 'contain') {
      const bound = (target: number, source: number) => {
        if (fit !== 'contain' && withoutEnlargement === 'clamp' && target > source) return source
        if (fit !== 'cover' && withoutReduction && target < source) return source
        return target
      }
      return { width: bound(w, width), height: bound(h, height) }
    }
  } else if (w === undefined && h === undefined)
    throw invalidInput('Resize requires a width or height')

  const scale = limit(
    w === undefined
      ? Number(h) / height
      : h === undefined
        ? w / width
        : (fit === 'inside' ? Math.min : Math.max)(w / width, h / height),
  )
  return {
    width: scaledDimension(width, scale),
    height: scaledDimension(height, scale),
  }
}
