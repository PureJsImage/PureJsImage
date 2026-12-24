import type { ProgramStep } from '../blocks/check.ts'
import { ownImage, type Step, stepKey, wholeArea, withoutObjects } from '../blocks/step.ts'
import { invalidInput } from '../errors.ts'
import type { ResizeOptions } from '../pipeline.ts'

type Size = Readonly<{ width: number; height: number }>

const pictureOf = (photo: Step, { width, height }: Size) => {
  const resize: ResizeOptions = { width, height, fit: 'fill' }
  return photo.smaller?.({ width, height, resize }, wholeArea(photo.image))
}

/** True when the decoder of this image can give a part of it at another size. */
export const decodesParts = (photo: Step) => !!pictureOf(photo, { width: 1, height: 1 })

/**
 * A photo, or a part of it, at the size of one picture. The decoder reads only the rows and columns
 * under it, and a JPEG at a reduced size where it can. The `resize` step does the same, but it leaves
 * a part at full size to a decoder that starts at the first row.
 */
export const photoPart = (size: Size): ProgramStep => ({
  block: 'resize',
  values: { ...size, fit: 'fill' },
  definition: {
    parameters: {},
    accepts: ['color', 'values'],
    gives: 'same',
    otherNames: [],
    example: [],
    load: async () => ({
      connect(input, values, context) {
        const photo = pictureOf(input, size)
        if (!photo) throw invalidInput('This image has no reduced size')
        const { components, ranges, ...pixels } = photo
        return {
          ...withoutObjects(input),
          components,
          ranges,
          image: ownImage(context, {
            values: [],
            ...pixels,
            key: stepKey(input, context, values),
            width: size.width,
            height: size.height,
            place: input.image.place,
            channels: components.length,
            keep: true,
            inputs: [],
            needs: (area) => area,
          }),
        }
      },
    }),
  },
})
