import { type Background, calculateResizeDimensions, type ResizeOptions } from '../pipeline.ts'
import type { ConvertFit, ConvertRecipe } from './recipe.ts'

export interface Box {
  readonly width: number
  readonly height: number
}

export interface OutputSize extends Box {
  /** Absent when the output keeps every pixel. */
  readonly resize?: ResizeOptions
  /** The size fields that give this size again. */
  readonly recipe: Pick<ConvertRecipe, 'width' | 'height' | 'fit'>
}

/** The largest box of the same shape with at most `maximum` pixels. */
function withinPixels({ width, height }: Box, maximum: number): Box {
  if (width * height <= maximum) return { width, height }
  const w = Math.min(maximum, Math.max(1, Math.floor(Math.sqrt((maximum * width) / height))))
  const h = Math.max(1, Math.min(Math.floor(maximum / w), Math.round((w * height) / width)))
  return { width: w, height: h }
}

/** A size that was worked out here, not given by the caller. */
export function exactSize({ width, height }: Box): OutputSize {
  const size = { width, height, fit: 'fill' as const }
  return { width, height, resize: size, recipe: size }
}

const same = (a: Box, b: Box) => a.width === b.width && a.height === b.height

function insideSize(source: Box, { width, height, maxPixels = Infinity }: ConvertRecipe) {
  let box = source
  let resize: ResizeOptions | undefined
  if (width !== undefined && height !== undefined) resize = { width, height, fit: 'inside' }
  else if (width !== undefined) resize = { width }
  else if (height !== undefined) resize = { height }
  if (resize) {
    resize = { ...resize, withoutEnlargement: true }
    box = calculateResizeDimensions(source.width, source.height, resize)
  }
  if (box.width * box.height > maxPixels) return exactSize(withinPixels(box, maxPixels))
  return {
    width: box.width,
    height: box.height,
    ...(resize && !same(box, source) ? { resize } : {}),
    recipe: {
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
      ...(resize ? { fit: 'inside' as const } : {}),
    },
  }
}

function boxSize(source: Box, wanted: Box, fit: ConvertFit, background: Background, max: number) {
  // Never enlarge. A box larger than the picture keeps its shape and becomes smaller.
  const scale =
    fit === 'contain' ? 1 : Math.max(1, wanted.width / source.width, wanted.height / source.height)
  const { width, height } = withinPixels(
    {
      width: Math.max(1, Math.round(wanted.width / scale)),
      height: Math.max(1, Math.round(wanted.height / scale)),
    },
    max,
  )
  const size = { width, height, fit }
  const resize = fit === 'contain' ? { ...size, withoutEnlargement: true, background } : size
  return { width, height, recipe: size, ...(same(size, source) ? {} : { resize }) }
}

/** Work out the output size. `source` is the upright picture after the region was cut out. */
export function outputSize(source: Box, recipe: ConvertRecipe, background: Background): OutputSize {
  const { width, height, maxPixels = Infinity, fit = 'inside' } = recipe
  return fit === 'inside' || width === undefined || height === undefined
    ? insideSize(source, recipe)
    : boxSize(source, { width, height }, fit, background, maxPixels)
}
