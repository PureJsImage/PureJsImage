import { sourceFacts } from '../codec.ts'
import type { ImageInput } from '../source.ts'
import { describeImage } from './describe.ts'
import type { Discover } from './formats.ts'
import { checkComponent, checkFrame, fixedPhotoAxes, noPhotoPlane } from './geometry.ts'
import { InspectionError, withInput } from './inspect.ts'
import { imageLimits } from './limits.ts'
import type { SelectionOptions } from './selection.ts'
import type { Inspection } from './types.ts'

/** Inspect headers and dataset descriptions. This does not verify every pixel. */
export async function inspect(
  input: ImageInput,
  options: SelectionOptions,
  discover: Discover,
  operations?: typeof import('./operations.ts').operations,
): Promise<Inspection> {
  try {
    return await withInput(
      input,
      options,
      async (session) => {
        const { opened } = session
        let inspection = session.inspection
        const { channel, at, axes, component, frame, level } = options
        if (
          channel === undefined &&
          level === undefined &&
          !at &&
          !axes &&
          component === undefined &&
          frame === undefined
        ) {
          const can = await operations?.(session, options)
          if (can?.length) inspection = { ...inspection, can }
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
          const { metadata, codec, source } = pictureAt(opened, options.dataset)
          if (frame !== undefined) checkFrame(frame, metadata.frames ?? 1)
          const page =
            frame && codec[sourceFacts]?.frameGeometry
              ? await codec.metadata(source, imageLimits(inspection.limits, codec), {
                  frame,
                  ...(options.signal ? { signal: options.signal } : {}),
                })
              : metadata
          if (component !== undefined) checkComponent(component, page)
          const { next: _next, ...facts } = inspection
          return {
            ...facts,
            ...(page === metadata ? {} : { image: describeImage(page, true).image }),
            message: 'Use openImage(address) with the same address to read this picture.',
          }
        }
        if (opened.kind === 'image' && !opened.native)
          throw axes ? fixedPhotoAxes() : noPhotoPlane(options)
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
      true,
    )
  } catch (error) {
    if (error instanceof InspectionError) {
      const report = error.inspection
      if (
        operations &&
        report.code === 'MISSING_COMPANION' &&
        report.reader?.id === 'purejsimage/envi'
      )
        return {
          ...report,
          can: [
            {
              name: 'peak-ratio',
              about: 'Measure corrected A/B ratios.',
              reason: report.message ?? 'Supply the ENVI header and samples together.',
            },
          ],
        }
      return report
    }
    throw error
  }
}
