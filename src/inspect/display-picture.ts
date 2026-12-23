import { asPicture } from '../codec.ts'
import { ImageError } from '../errors.ts'
import type { Photo } from './discover.ts'
import type { Session } from './inspect.ts'
import { imageLimits } from './limits.ts'
import type { SelectionOptions } from './selection.ts'

/** A crop still refers to the picture. Choosing a plane asks for the original numbers. */
export function defaultPicture(session: Session, options: SelectionOptions) {
  const { opened } = session
  if (opened.kind !== 'native' || !(asPicture in opened.document)) return
  const { dataset, channel, component, frame, level, axes, at, kind, stored } = options
  if (
    dataset !== undefined ||
    channel !== undefined ||
    component !== undefined ||
    frame !== undefined ||
    level !== undefined ||
    axes ||
    at ||
    // The picture is in color already.
    (kind && kind !== 'color') ||
    stored
  )
    return
  const { datasets, reader } = opened.document
  if (
    reader.id === 'purejsimage/exr' &&
    datasets.length === 1 &&
    !datasets[0]?.descriptor.axes.some((axis) => axis.kind === 'channel' && axis.length > 1)
  )
    return
  return opened.document[asPicture]
}

export async function displayPicture(
  session: Session,
  options: SelectionOptions,
): Promise<Photo | undefined> {
  const display = defaultPicture(session, options)
  if (!display) return
  if (session.picture) return session.picture
  const { source, inspection } = session
  const codec = await display()
  try {
    const metadata = await codec.metadata(
      source,
      imageLimits(inspection.limits, codec.format),
      options,
    )
    session.picture = { kind: 'image', codec, source, metadata }
    return session.picture
  } catch (error) {
    if (
      codec.format === 'exr' &&
      error instanceof ImageError &&
      error.code === 'UNSUPPORTED_OPERATION'
    )
      return
    throw error
  }
}
