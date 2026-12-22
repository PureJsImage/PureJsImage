import type { Area, Place } from '../../engine/types.ts'
import { invalidInput } from '../../errors.ts'
import { type Context, cut, type Step } from '../step.ts'
import { swappedSpace, turned } from './turn.ts'

/** A picture without a position on a map or a scale. Pixels are counted from its first corner. */
export const pixelPlace = (
  file: number,
  width: number,
  height: number,
  stepX = 1,
  stepY = 1,
): Place => ({ space: `pixels of file ${file}, ${width} x ${height}`, x: 0, y: 0, stepX, stepY })

/** True for a map position or a scale. */
export const hasPosition = ({ space }: Place) => !space.startsWith('pixels of file ')
const pictureSize = ({ space }: Place) => space.slice(space.indexOf(',') + 2)
/** Pictures of the same size count the same pixels. */
export const samePicture = (a: Place, b: Place) =>
  !hasPosition(a) && !hasPosition(b) && pictureSize(a) === pictureSize(b)

/** A shift or a size may be off by this part of a pixel. Files round their positions. */
const slack = 0.01

const digits = (value: number) => Number(value.toPrecision(7))
const pixelSize = ({ stepX, stepY }: Place) =>
  `${digits(Math.abs(stepX))} x ${digits(Math.abs(stepY))}`
const sizeOf = ({ image }: Step) => `${image.width} x ${image.height}`

/** Which part of an axis both images cover, for both of them. */
function common(first: number, step: number, length: number, other: number, otherLength: number) {
  const shift = (other - first) / step
  const whole = Math.round(shift)
  const start = Math.max(0, whole)
  const end = Math.min(length, whole + otherLength)
  return { shift, start, otherStart: start - whole, length: end - start }
}

/** Both hold the same rows and columns of their files, at the same scale. */
const sameCut = ({ layout: a }: Step, { layout: b }: Step) =>
  a.x === b.x &&
  a.y === b.y &&
  a.scaleX === b.scaleX &&
  a.scaleY === b.scaleY &&
  a.swapped === b.swapped

/**
 * The other image with its rows and columns in the order of this one, when both count the same
 * positions. Files without a position keep their order, because somebody may have turned one of
 * them to make it fit.
 */
export function facing(context: Context, { image }: Step, other: Step): Step {
  const { space, stepX, stepY } = image.place
  const from = other.image.place
  const swap = from.space !== space && swappedSpace(from.space) === space
  if (from.space !== space && !swap) return other
  const flipX = stepX * (swap ? from.stepY : from.stepX) < 0
  const flipY = stepY * (swap ? from.stepX : from.stepY) < 0
  if (!swap && !flipX && !flipY) return other
  const key = `${other.image.key}/turned${JSON.stringify([swap, flipX, flipY])}`
  return turned(context, other, key, { swap, flipX, flipY })
}

/**
 * The same place in two images, without resampling: both are cut to the area that they share. Their
 * positions decide. When one of them has none, both must have the same size and the same crop, and
 * the first image gets a note about it.
 */
export function shared(
  context: Context,
  whole: Step,
  second: Step,
  id: string,
): readonly [Step, Step] {
  const other = facing(context, whole, second)
  const turnNote = `Step ${context.step} (${context.block}) turned "${id}" like this image, so that equal positions lie on each other.`
  const input = other === second ? whole : { ...whole, notes: [...whole.notes, turnNote] }
  const a = input.image.place
  const b = other.image.place
  const text = context.written?.(id)
  const match = `Add a match step before this one. It gives both images the pixels of "${id}"${
    text ? `: {"match":{"with":${text}}}` : ''
  }.`
  if (a.space !== b.space) {
    if (hasPosition(a) !== hasPosition(b)) {
      const only = `nly one of the two images has a position (${hasPosition(a) ? a.space : b.space})`
      const equal = sizeOf(input) === sizeOf(other)
      if (!equal || !sameCut(input, other))
        throw invalidInput(
          equal
            ? `O${only}, and they hold different parts or levels of their files, so they cannot be laid over each other. Open the same region and level of both. ${match}`
            : `O${only}, and their sizes differ: ${sizeOf(input)} and ${sizeOf(other)}. Use an image of the same size, or open the same region and level of both.`,
        )
      const note = `Step ${context.step} (${context.block}) joined this image and "${id}" by pixel position, because o${only} and both are ${sizeOf(input)}.`
      return [{ ...input, notes: [...input.notes, note] }, other]
    }
    if (hasPosition(a))
      throw invalidInput(
        `The two images use different coordinate systems or units: ${a.space} and ${b.space}. match needs the same one as well.`,
      )
    if (sizeOf(input) === sizeOf(other)) return [input, other]
    if (!samePicture(a, b))
      throw invalidInput(
        `The two images have different sizes, ${sizeOf(input)} and ${sizeOf(other)}, and no position. Open the same region of both, or use match when both have a position.`,
      )
  }
  const across = common(a.x, a.stepX, input.image.width, b.x, other.image.width)
  const down = common(a.y, a.stepY, input.image.height, b.y, other.image.height)
  const drift = (stepA: number, stepB: number, length: number) =>
    Math.abs(stepB / stepA - 1) * Math.max(1, length) > slack
  if (drift(a.stepX, b.stepX, across.length) || drift(a.stepY, b.stepY, down.length))
    throw invalidInput(
      `The pixels of the two images have different sizes: ${pixelSize(a)} and ${pixelSize(b)}. ${match}`,
    )
  if (across.length <= 0 || down.length <= 0)
    throw invalidInput('The two images cover different places. They share no pixel.')
  const parts = [across, down].map(({ shift }) => Math.abs(shift - Math.round(shift)))
  const part = Math.max(...parts)
  if (part > slack)
    throw invalidInput(
      `The pixels of the two images are shifted by ${digits(part).toFixed(2)} of a pixel, not by whole pixels. ${match}`,
    )
  const size = { width: across.length, height: down.length }
  const take = (step: Step, x: number, y: number) => {
    const area: Area = { x, y, ...size }
    return cut(context, step, `${step.image.key} cut ${Object.values(area).join()}`, area)
  }
  return [take(input, across.start, down.start), take(other, across.otherStart, down.otherStart)]
}

/** Cut an image and all second images of a step to the area that every one of them covers. */
export function sharedAll(context: Context, input: Step) {
  const others = [...(context.others ?? [])]
  let area = input
  for (const [id, other] of others) [area] = shared(context, area, other, id)
  const cut = others.map(([id, other]) => [id, shared(context, area, other, id)[1]] as const)
  return { input: area, others: new Map(cut) }
}
