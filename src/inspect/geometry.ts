import { invalidInput } from '../errors.ts'
import type { CropOptions } from '../pipeline.ts'
import type { PhotoMetadata } from './discover.ts'

// Undo display reflections before transposing the crop into stored pixels.
export function photoGeometry(metadata: Pick<PhotoMetadata, 'width' | 'height' | 'orientation'>) {
  const { orientation = 1 } = metadata
  const swap = orientation >= 5 && orientation <= 8
  const width = swap ? metadata.height : metadata.width
  const height = swap ? metadata.width : metadata.height
  const flipX = [2, 3, 6, 7].includes(orientation)
  const flipY = [3, 4, 7, 8].includes(orientation)
  function stored(region: CropOptions) {
    const x = flipX ? width - region.x - region.width : region.x
    const y = flipY ? height - region.y - region.height : region.y
    return swap
      ? { x: y, y: x, width: region.height, height: region.width }
      : { x, y, width: region.width, height: region.height }
  }
  return { width, height, orientation, swap, flipX, flipY, stored }
}

export function checkedRegion(region: CropOptions | undefined) {
  if (region === undefined) return
  const { x, y, width, height } = region
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  )
    throw invalidInput('Use a nonnegative origin and positive integer width and height')
  return { x, y, width, height }
}

export const fixedPhotoAxes = () =>
  invalidInput(
    'This picture has fixed horizontal and vertical axes. Leave out "axes". Use "region" to crop it.',
  )

/** Name the choice that an ordinary picture does not have, and the one that does the job. */
export const noPhotoPlane = ({ channel }: { readonly channel?: unknown }) =>
  invalidInput(
    channel === undefined
      ? 'This is an ordinary picture without "at" or "level". Set "frame" to choose an image or "region" to crop it.'
      : 'An ordinary picture has no "channel". Set "component" to 0 for red, 1 for green or 2 for blue.',
  )

/** One of the images of an animation or a TIFF, from 0. */
export function checkFrame(frame: number, frames: number) {
  if (Number.isSafeInteger(frame) && frame >= 0 && frame < frames) return
  throw invalidInput(
    frames === 1
      ? 'This file has one frame. Set "frame" to 0 or leave it out.'
      : `"frame" is ${frame}. Set "frame" to a number from 0 to ${frames - 1}.`,
  )
}

/** The colors of an ordinary picture are its components. */
export function checkComponent(component: number, { hasAlpha }: { readonly hasAlpha?: boolean }) {
  const names = ['red', 'green', 'blue', ...(hasAlpha ? ['alpha'] : [])]
  if (names[component] !== undefined) return
  throw invalidInput(
    `There is no component ${component}. Choose one of: ${names.map((name, i) => `${i} (${name})`).join(', ')}.`,
  )
}

export const pageMessage =
  'Use "page" only for PDF files. In other files set "frame" to a page or "dataset" to a layer, from 0.'
