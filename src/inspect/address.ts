import { invalidInput } from '../errors.ts'
import type { ImageInput } from '../source.ts'
import type { Discover } from './formats.ts'
import { InspectionError, withInput } from './inspect.ts'
import type { SelectionOptions } from './selection.ts'
import type { Inspection } from './types.ts'

/** Inspect headers and dataset descriptions. This does not verify every pixel. */
export async function inspect(
  input: ImageInput,
  options: SelectionOptions,
  discover: Discover,
): Promise<Inspection> {
  try {
    return await withInput(
      input,
      options,
      async (session) => {
        const { inspection, opened } = session
        const { channel, at, axes, component, frame, level } = options
        if (
          channel === undefined &&
          level === undefined &&
          !at &&
          !axes &&
          component === undefined &&
          frame === undefined
        ) {
          if (inspection.message || inspection.next?.[0] !== 'preview') return inspection
          const file =
            options.dataset === undefined ? 'file' : `{ file, dataset: ${options.dataset} }`
          const override = options.reader ? `, { reader: ${JSON.stringify(options.reader)} }` : ''
          return { ...inspection, message: `Use preview(${file}${override}) for a small picture.` }
        }
        if (
          opened.kind === 'image' &&
          channel === undefined &&
          level === undefined &&
          !at &&
          !axes &&
          (!opened.native || component === undefined)
        ) {
          const { pictureAt } = await import('./pictures.ts')
          const { metadata } = pictureAt(opened, options.dataset)
          if (
            frame !== undefined &&
            (!Number.isSafeInteger(frame) || frame < 0 || frame >= (metadata.frames ?? 1))
          )
            throw invalidInput('Choose a frame listed by inspect.')
          if (
            component !== undefined &&
            (!Number.isSafeInteger(component) ||
              component < 0 ||
              component >= (metadata.hasAlpha ? 4 : 3))
          )
            throw invalidInput('Choose a component of this picture.')
          const { next: _next, ...facts } = inspection
          return {
            ...facts,
            message: 'Use openImage(address) with the same address to read this picture.',
          }
        }
        const { selectedSamples } = await import('./component.ts')
        const { selectPlane } = await import('./selection.ts')
        const dataset = await selectedSamples(session, options)
        const { selection } = selectPlane(session, dataset, options)
        const { next: _next, ...facts } = inspection
        return {
          ...facts,
          selection,
          message:
            level === undefined
              ? 'Use openImage(address) with the same address to read this plane.'
              : `Use openImage(address, { level: ${level} }) to read this plane.`,
        }
      },
      discover,
    )
  } catch (error) {
    if (error instanceof InspectionError) return error.inspection
    throw error
  }
}
