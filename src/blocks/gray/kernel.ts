import type { SampleType, Tile } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { rec709Luma } from '../../luma.ts'
import type { Markers } from '../shared/window.ts'
import {
  type Context,
  componentList,
  digitsNote,
  filteredOutput,
  isWide,
  type NumberSamples,
  oneComponent,
  pixelImage,
  type Step,
} from '../step.ts'

/** Rec. 709 gray of 8-bit colors without missing samples. */
function grayBytes(input: Tile, output: NumberSamples) {
  const { stride, channels, width, height, data } = input
  if (!(data instanceof Uint8Array) || !(output instanceof Uint8Array))
    throw invalidInput('Gray of bytes needs bytes.')
  for (let row = 0, i = 0; row < height; row++)
    for (let x = 0, at = row * stride; x < width; x++, at += channels, i++)
      // The array cuts off the fraction, so this is the same as Math.round().
      output[i] = rec709Luma(data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0) + 0.5
}

/** A pixel is missing only when all of its colors are. One color often equals a marker by chance. */
function graySamples(
  input: Tile,
  output: NumberSamples,
  missing: readonly Markers[],
  whole: boolean,
) {
  const { stride, channels, width, height, data } = input
  const colors = missing.length
  for (let row = 0, i = 0; row < height; row++)
    for (let x = 0, at = row * stride; x < width; x++, at += channels, i++) {
      let present = false
      for (let c = 0; c < colors && !present; c++) {
        const sample = data[at + c] ?? 0
        const value = Number(sample)
        present = value - value === 0 && !missing[c]?.includes(sample)
      }
      if (!present) {
        output[i] = Number.NaN
        continue
      }
      const red = Number(data[at])
      const value = colors === 1 ? red : rec709Luma(red, Number(data[at + 1]), Number(data[at + 2]))
      output[i] = whole ? Math.round(value) : value
    }
}

/** Colors as one gray component, with the weights and the rounding of `grayscale()`. */
export function gray(input: Step, context: Context): Step {
  const { image, components, ranges } = input
  const color = image.kind === 'color'
  if (!color && components.length === 1) return input
  if (!color && !(components.length === 2 && components[1]?.kind === 'alpha'))
    throw invalidInput(
      `Gray needs red, green and blue. This image has ${componentList(components)}. Set "component" in the next step instead.`,
    )
  const missing = components.slice(0, color ? 3 : 1).map((component) => component.missing)
  const whole = !image.type.startsWith('float')
  // A gray value can equal a marker by chance, so a missing pixel becomes NaN.
  const marked = missing.some((markers) => markers.length)
  const type: SampleType = marked || isWide(image.type) ? 'float64' : image.type
  const bytes = type === 'uint8' && color
  const made = pixelImage(
    context,
    image,
    { key: `${image.key}/gray`, type, kind: 'values', ...filteredOutput(image) },
    (tile, _area, output) =>
      bytes ? grayBytes(tile, output) : graySamples(tile, output, missing, whole),
  )
  const component = { id: 'gray', name: 'Gray', kind: 'intensity', missing: [] } as const
  return {
    ...oneComponent(input, made, component, ranges?.[0]),
    notes: [...input.notes, ...digitsNote(image, context)],
  }
}

export const connect = (input: Step, _values: object, context: Context) => gray(input, context)
