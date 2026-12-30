import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { asPicture, sourceFacts } from '../codec.ts'
import { ImageError } from '../errors.ts'
import { recognizeInputFormat } from '../input-format.ts'
import type { PhotoMetadata } from '../inspect/discover.ts'
import type { Formats } from '../inspect/formats.ts'
import type { Session } from '../inspect/inspect.ts'
import { imageLimits } from '../inspect/limits.ts'
import type { ImageSource } from '../source.ts'
import type { PhotoFile } from './photo.ts'
import type { ConvertRecipe } from './recipe.ts'
import { headerBytes, holdsValues } from './recipe.ts'

/**
 * A TIFF or JPEG 2000 with a place on a map opens as data. It is still a picture when it holds
 * colors, a palette, or gray with 8 bits or fewer. `whole` is false when only its reader can make
 * the picture, for example from the smaller copies of a large slide.
 */
export async function storedPicture(
  session: Session,
  recipes: readonly ConvertRecipe[],
  source: ImageSource,
  formats: Formats,
  signal: AbortOptions,
): Promise<{ readonly whole: boolean; readonly file?: PhotoFile } | undefined> {
  const { opened, inspection } = session
  if (opened.kind !== 'native') return
  const { document } = opened
  const { datasets, reader } = document
  source = session.source
  const display = asPicture in document ? document[asPicture] : undefined
  if (display) {
    const { outputSize } = await import('./size.ts')
    const { limits } = inspection
    // Recheck only outputs that could use a camera preview the group had to skip.
    const separate = new Set<ConvertRecipe>()
    const codec = await display((copy, whole) => {
      const fits = recipes.filter((recipe) => {
        if (recipe.region) return copy.width === whole.width && copy.height === whole.height
        const expected = outputSize(whole, recipe, '#ffffff')
        const actual = outputSize(copy, recipe, '#ffffff')
        return (
          copy.width >= expected.width &&
          copy.height >= expected.height &&
          actual.width === expected.width &&
          actual.height === expected.height
        )
      })
      if (fits.length === recipes.length) return true
      for (const recipe of fits) separate.add(recipe)
      return false
    })
    const { format } = codec
    try {
      const metadata: PhotoMetadata = await codec.metadata(
        source,
        imageLimits(limits, codec),
        signal,
      )
      const id = metadata.displayId ?? format
      const previews = new Map<ConvertRecipe, PhotoFile>()
      for (const recipe of separate) {
        const selected = await storedPicture(session, [recipe], source, formats, signal)
        if (selected?.file) previews.set(recipe, selected.file)
      }
      return {
        whole: true,
        file: {
          codec,
          metadata,
          source,
          limits,
          reader: `purejsimage/codecs/${id}`,
          ...(previews.size && { previews }),
          ...(datasets[0]?.descriptor.spatialReference ? { placed: true } : {}),
        },
      }
    } catch (error) {
      if (
        codec[sourceFacts]?.display !== 'camera' &&
        error instanceof ImageError &&
        (error.code === 'UNSUPPORTED_OPERATION' || error.code === 'LIMIT_EXCEEDED')
      )
        return
      throw error
    }
  }
  const [entry] = datasets
  if (!entry) return
  const header = await source.read(0, Math.min(headerBytes, source.size), signal)
  const format = recognizeInputFormat(header)?.registeredFormat
  if (!format) return
  const codec = await formats.codec(format, 'samples')
  if (!codec?.createDecoder) return
  const { limits } = inspection
  const codecLimits = imageLimits(limits, codec)
  let metadata: PhotoMetadata
  try {
    metadata = await codec.metadata(source, codecLimits, signal)
  } catch {
    throwIfAborted(signal.signal)
    return
  }
  if (holdsValues(metadata, codec)) return
  if (
    datasets.length > 1 ||
    (reader.id !== `purejsimage/${format}` && reader.id !== 'purejsimage/geo/world-file')
  )
    return { whole: false }
  const result = await document.openDataset(entry.id, signal)
  const { descriptor } = 'scientificDataset' in result ? result.scientificDataset : result
  const flat = descriptor.axes.every(
    ({ id, length }) => length === 1 || /^(?:x|y|page|frame)$/iu.test(id),
  )
  if (!flat) return
  if (descriptor.levels.length > 1) return { whole: false }
  if (metadata.hasAlpha && descriptor.components.at(-1)?.kind !== 'alpha') return
  try {
    // The codec may not know the compression that the reader knows.
    await codec.createDecoder(source, codecLimits, { colorOutput: 'srgb', ...signal })
  } catch {
    throwIfAborted(signal.signal)
    return { whole: false }
  }
  const placed = descriptor.spatialReference !== undefined
  const picture = { codec, source, metadata, limits, placed }
  return { whole: true, file: { ...picture, reader: `purejsimage/codecs/${format}` } }
}
