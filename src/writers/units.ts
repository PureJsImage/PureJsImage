import type { WrittenImage } from '../programs/writer.ts'
import type { ScientificConversion } from '../scientific/dataset.ts'
import { plainUnit } from '../units.ts'

interface Unit {
  /** Meters or seconds. */
  readonly size: number
  /** Symbol in OME-XML. */
  readonly symbol: string
  /** Name in OME-Zarr. */
  readonly name: string
}

const unit = (size: number, symbol: string, name: string): Unit => ({ size, symbol, name })

const lengths: readonly Unit[] = [
  unit(1e-15, 'fm', 'femtometer'),
  unit(1e-12, 'pm', 'picometer'),
  unit(1e-10, 'Å', 'angstrom'),
  unit(1e-9, 'nm', 'nanometer'),
  unit(1e-6, 'µm', 'micrometer'),
  unit(1e-3, 'mm', 'millimeter'),
  unit(1e-2, 'cm', 'centimeter'),
  unit(0.0254, 'in', 'inch'),
  unit(0.3048, 'ft', 'foot'),
  unit(1, 'm', 'meter'),
  unit(1000, 'km', 'kilometer'),
]
const times: readonly Unit[] = [
  unit(1e-9, 'ns', 'nanosecond'),
  unit(1e-6, 'µs', 'microsecond'),
  unit(1e-3, 'ms', 'millisecond'),
  unit(1, 's', 'second'),
  unit(60, 'min', 'minute'),
  unit(3600, 'h', 'hour'),
  unit(86400, 'd', 'day'),
]

const plain = (text: string) =>
  plainUnit(text.trim()).replace(/^us$/u, 'µs').replace(/metre/iu, 'meter')

const find = (units: readonly Unit[], text: string | undefined) => {
  if (text === undefined) return undefined
  const wanted = plain(text)
  const word = wanted.toLowerCase().replace('ångström', 'angstrom').replace(/s$/u, '')
  return units.find(({ symbol, name }) => symbol === wanted || name === word)
}

export const lengthUnit = (text: string | undefined) => find(lengths, text)
export const timeUnit = (text: string | undefined) => find(times, text)

export interface PixelScale {
  readonly unit: string
  readonly x: number
  readonly y: number
  /** Position of the middle of the first pixel. */
  readonly startX: number
  readonly startY: number
}

/** Size of a pixel in the unit of the image, if there is one. */
export function pixelScale({ place, pixelSize }: WrittenImage): PixelScale | undefined {
  const { space, x, y, stepX, stepY } = place
  if (lengthUnit(space))
    return { unit: space, x: stepX, y: stepY, startX: x + stepX / 2, startY: y + stepY / 2 }
  if (!pixelSize) return undefined
  // A cropped image keeps its distance from the first pixel of the source.
  const from = (start: number, step: number, size: number) =>
    space.startsWith('pixels') ? ((start + (step - 1) / 2) / step) * size : 0
  return {
    ...pixelSize,
    startX: from(x, stepX, pixelSize.x),
    startY: from(y, stepY, pixelSize.y),
  }
}

/** The image lies on a map: it has a coordinate system, or a space that is no unit. */
export const isMap = ({ place, coordinateSystem }: WrittenImage) =>
  coordinateSystem !== undefined || !(place.space.startsWith('pixels') || lengthUnit(place.space))

/** What the samples of each component stand for. Nothing when no component says it. */
export function conversionsOf(
  components: readonly { readonly unit?: string; readonly conversion?: ScientificConversion }[],
): Pick<WrittenImage, 'conversions'> {
  if (!components.some(({ unit, conversion }) => unit || conversion)) return {}
  return {
    conversions: components.map(
      ({ unit, conversion = { scale: 1, offset: 0, ...(unit ? { unit } : {}) } }) => conversion,
    ),
  }
}
