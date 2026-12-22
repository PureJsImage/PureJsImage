import { invalidInput } from '../../errors.ts'
import type { OperationJsonObject } from '../../operations/descriptor.ts'
import { lengthUnit } from '../../writers/units.ts'
import { type Context, derived, type Step } from '../step.ts'
import { annotate } from '../text/annotate.ts'

function longest(limit: number) {
  const power = Math.floor(Math.log10(limit))
  for (const factor of [5, 2, 1]) {
    const length = Number(`${factor}e${power}`)
    if (length <= limit) return length
  }
  return Number(`5e${power - 1}`)
}

// Shift the decimal point so a rounding error cannot change the unit at a boundary.
function readable(length: number, { symbol, size }: { symbol: string; size: number }) {
  if (
    symbol === 'ft' ||
    symbol === 'in' ||
    (symbol === 'cm' && length >= 1 && length < 1000) ||
    (symbol === 'Å' && length < 10)
  )
    return `${length} ${symbol}`
  const [digits, power] = length.toExponential().split('e')
  const exponent = Number(power) + Math.round(Math.log10(size))
  const group = Math.max(-3, Math.min(1, Math.floor(exponent / 3)))
  const value = Number(`${digits}e${exponent - 3 * group}`)
  return `${value} ${['nm', 'µm', 'mm', 'm', 'km'][group + 3]}`
}

export function connect(input: Step, values: OperationJsonObject, context: Context): Step {
  const { unit, coordinates } = input.layout.axes[0]
  // WGS 84 UTM and Web Mercator measure projected coordinates in metres.
  const code = input.map?.epsg ?? 0
  const metres =
    (input.map?.straight || input.map?.swapped) &&
    (code === 3857 || (code >= 32601 && code <= 32660) || (code >= 32701 && code <= 32760))
  const axis = lengthUnit(metres ? 'm' : unit)
  const scale = metres
    ? Math.abs(input.image.place.stepX)
    : axis && coordinates.type === 'linear'
      ? Math.abs(coordinates.step)
      : 0
  const known = scale > 0 && Number.isFinite(scale) ? axis : undefined
  const pixel = known ? scale : 1
  const length = Number(values.length ?? longest((input.image.width * pixel) / 4))
  const pixels = Math.round(length / pixel)
  if (!Number.isSafeInteger(pixels) || pixels < 1 || pixels > input.image.width)
    throw invalidInput('Choose a scale bar length of at least one pixel that fits in the picture.')
  const label = known ? readable(length, known) : `${length} px`
  const result = annotate(input, values, context, label, pixels)
  const note = known ? '' : ' No horizontal length unit was found. The bar counts output pixels.'
  const notes = [
    ...result.notes,
    `Step ${context.step} (scaleBar) drew ${label} across ${pixels} pixels.${note}`,
  ]
  if (values.length !== undefined) return { ...result, notes }
  const value = derived(context, `${result.image.key}:length`, [], () => length)
  return {
    ...result,
    notes,
    automatic: [...result.automatic, { step: context.step, parameter: 'length', value }],
  }
}
