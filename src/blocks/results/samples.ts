import { change } from '../../convert/report.ts'
import type { EngineValue, Scan, Tile } from '../../engine/types.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { PreviewPlatform } from '../../inspect/preview.ts'
import { needsMissingTag, sampleTypes } from '../../programs/planes.ts'
import type { Change, OutputFormat, PictureFormat } from '../../programs/types.ts'
import type { SampleWriter, WrittenAxis, WrittenImage } from '../../programs/writer.ts'
import { type ImageSink, Uint8ArraySink } from '../../sink.ts'
import type { EntrySink } from '../../writers/entries.ts'
import { createEntryWriter, createSampleWriter } from '../../writers/index.ts'
import { isFloat } from '../../writers/tiles.ts'
import { conversionsOf, lengthUnit } from '../../writers/units.ts'
import { onlyDown } from '../shared/north-up.ts'
import { northFirst } from '../shared/turn.ts'
import {
  type Context,
  given,
  imageBytes,
  isWide,
  ownValue,
  pixelImage,
  type Step,
} from '../step.ts'
import { northMessage, sizeChanges } from './changes.ts'
import type { WrittenFile } from './file.ts'
import { numberOf, onceOnly } from './once.ts'
import { copySamples, outputShape } from './pixels.ts'
import { stackOf } from './stack.ts'

type SampleFormat = Exclude<OutputFormat, PictureFormat>
type Target = ImageSink | EntrySink

/** The sink of the caller, or memory. */
class Counted implements ImageSink {
  size = 0
  readonly #sink: ImageSink
  readonly patch?: (offset: number, bytes: Uint8Array) => Promise<void>
  constructor(sink: ImageSink) {
    this.#sink = sink
    if (sink.patch) this.patch = async (offset, bytes) => sink.patch?.(offset, bytes)
  }
  async write(chunk: Uint8Array) {
    await this.#sink.write(chunk)
    this.size += chunk.length
  }
  close = () => this.#sink.close()
  abort = (reason: unknown) => this.#sink.abort(reason)
  /** All bytes, when they are in memory. */
  bytes = () => (this.#sink instanceof Uint8ArraySink ? this.#sink.toUint8Array() : undefined)
}

/** The same for an output of many files. */
class CountedEntries implements EntrySink {
  size = 0
  readonly #sink: EntrySink
  constructor(sink: EntrySink) {
    this.#sink = sink
  }
  async put(name: string, bytes: Uint8Array) {
    await this.#sink.put(name, bytes)
    this.size += bytes.length
  }
  close = () => this.#sink.close()
  abort = (reason: unknown) => this.#sink.abort(reason)
  bytes = () => undefined
}

/** A file that is being written, and how many bytes it has. */
class Open {
  readonly writer: SampleWriter
  readonly output: Counted | CountedEntries
  /** The sink that takes the files of the output, when it is a ZIP. */
  readonly #sink: Target
  #over = false
  constructor(writer: SampleWriter, output: Counted | CountedEntries, sink: Target = output) {
    this.writer = writer
    this.output = output
    this.#sink = sink
  }
  async finish() {
    await this.writer.finish()
    await this.#sink.close()
    this.#over = true
  }
  async abort(reason: unknown) {
    if (this.#over) return
    this.#over = true
    await this.#sink.abort(reason).catch(() => {})
  }
}

/** An OME-Zarr folder has no type of its own. This one is used by catalogs of data. */
const folderType = 'application/vnd.zarr'
export const mimeTypeOf = (format: SampleFormat, sink?: Target) =>
  sink && 'put' in sink ? folderType : sampleTypes[format]

/** Size of a pixel in a unit of length. */
function lengthOf({ layout: { axes } }: Step): WrittenImage['pixelSize'] {
  const [{ unit, coordinates: x }, { unit: other, coordinates: y }] = axes
  if (!unit || unit !== other || !lengthUnit(unit)) return
  if (x.type !== 'linear' || y.type !== 'linear') return
  return { unit, x: Math.abs(x.step), y: Math.abs(y.step) }
}

/** What the file cannot say, besides the changes that its writer reports. */
export function sampleLosses(step: Step, format: SampleFormat, turned: boolean): Change[] {
  const { map, image, components } = step
  const { unit, conversion } = components.find((item) => item.unit || item.conversion) ?? {}
  const own = !map && !lengthUnit(image.place.space) && !lengthOf(step)
  return [
    ...(turned ? [northMessage] : []),
    ...(map && !map.straight
      ? [
          change(
            'POSITION_DROPPED',
            'The pixels of this file are not an even grid along the axes of its map. The output has no position.',
          ),
        ]
      : []),
    ...(own ? sizeChanges(step) : []),
    ...(format === 'npy' && unit
      ? [change('UNITS_DROPPED', `The unit of the values, ${unit}, was left out.`)]
      : []),
    ...(format === 'npy' && conversion
      ? [
          change(
            'UNITS_DROPPED',
            `The file does not say that a value is ${conversion.scale} times the number plus ${conversion.offset}.`,
          ),
        ]
      : []),
  ]
}

function writtenImage(
  step: Step,
  axes: readonly WrittenAxis[],
  format: SampleFormat,
): WrittenImage {
  const { image, map } = step
  const { width, height, channels, type, kind, place } = image
  // An empty average is NaN. GDAL needs a tag to mask it in a TIFF.
  const missing =
    needsMissingTag(format) && isFloat(type) && !image.missing?.length
      ? [Number.NaN]
      : image.missing
  // A turned grid must not look like a straight one, and other units are no coordinate system.
  const straight = map ? map.straight : !step.layout.swapped && lengthUnit(place.space)
  const size = map || straight ? undefined : lengthOf(step)
  return {
    width,
    height,
    channels,
    type,
    kind,
    place: straight ? place : { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 },
    ...(size ? { pixelSize: size } : {}),
    ...(missing ? { missing } : {}),
    ...(step.components[0]?.whiteIsZero ? { whiteIsZero: true } : {}),
    ...conversionsOf(step.components),
    ...(map?.straight && (map.epsg || map.wkt)
      ? {
          coordinateSystem: {
            ...(map.epsg ? { epsg: map.epsg } : {}),
            ...(map.wkt ? { wkt: map.wkt } : {}),
          },
        }
      : {}),
    ...(axes.length ? { axes } : {}),
  }
}

export const turnSamples = (input: Step, format: SampleFormat) =>
  input.southFirst === true && format !== 'npy' && !onlyDown(input.image)

/** A file that holds the samples as numbers. NPY keeps the rows in the order of the file. */
export async function samplesOf(
  context: Context,
  input: Step,
  format: SampleFormat,
  sink: Target | undefined,
  { runtime }: PreviewPlatform,
): Promise<EngineValue<WrittenFile>> {
  if (sink && 'put' in sink && format !== 'ome-zarr')
    throw invalidInput(`A folder takes "ome-zarr" only. "${format}" is one file.`)
  const turned = turnSamples(input, format)
  const planes = (input.planes?.steps ?? [input]).map((plane) => {
    const step = turned ? northFirst(context, plane) : plane
    if (!step.image.compact) return step
    const { key, channels, kind, type } = outputShape(step.image)
    const image = pixelImage(
      context,
      step.image,
      { key: `${key}:float32`, channels, kind, type },
      (tile, area, data) =>
        copySamples(tile, { ...area, channels, stride: area.width * channels, data }),
    )
    return {
      ...step,
      image: { ...image, ...(step.image.missing ? { missing: step.image.missing } : {}) },
    }
  })
  const [step] = planes
  if (!step) throw invalidInput('The image has no planes.')
  const { image } = step
  const { width, height } = image
  const stack =
    format === 'ome-tiff' || format === 'ome-zarr'
      ? stackOf(input, format)
      : { axes: [], changes: [] }
  // Writer metadata accepts numbers only. A rounded marker can hide a different, valid sample.
  const dropped = new Set<bigint>()
  if (isWide(image.type))
    for (const plane of planes)
      for (const { missing } of plane.components)
        for (const marker of missing)
          if (typeof marker === 'bigint' && !Number.isSafeInteger(Number(marker)))
            dropped.add(marker)
  const original = writtenImage(step, stack.axes, format)
  const written = dropped.size
    ? {
        ...original,
        wideMissing: [...dropped],
        missing: original.missing?.filter(Number.isSafeInteger) ?? [],
      }
    : original

  async function create(target: Target): Promise<Open> {
    if (format !== 'ome-zarr') {
      if ('put' in target) throw invalidInput(`"${format}" is one file`)
      const output = new Counted(target)
      return new Open(await createSampleWriter(format, output, written, { runtime }), output)
    }
    if ('put' in target) {
      const output = new CountedEntries(target)
      return new Open(await createEntryWriter(format, output, written, { runtime }), output)
    }
    const { zipEntries } = await import('../../writers/entries.ts')
    const output = new Counted(target)
    const zip = zipEntries(output)
    return new Open(await createEntryWriter(format, zip, written, { runtime }), output, zip)
  }
  // The writer says how it wants its tiles, before anything is written.
  const { writer } = await create(sink ?? new Uint8ArraySink())
  const { passes, workingBytes } = writer
  const [block] = writer.tile
  const along = input.planes ? ` along ${input.planes.axes.join()}` : ''
  const key = `${image.key}${along}:${format} file${sink ? ` to sink ${numberOf(sink)}` : ''}`
  const open = sink && onceOnly(sink)

  const start = ownValue<Open>(context, {
    key: `${key} start`,
    name: `${format} file`,
    needs: [],
    block: 0,
    bytes: workingBytes + (sink ? 0 : 2 * planes.length * imageBytes(image)),
    begin: () => ({ finish: () => create(open?.() ?? new Uint8ArraySink()) }),
    drop: (file) => void file.abort(limitExceeded('The file is no longer needed.')),
  })
  const attempt = async <R>(file: Open, work: () => Promise<R>) => {
    try {
      return await work()
    } catch (error) {
      await file.abort(error)
      throw error
    }
  }
  /** The next plane. The one before it is finished then. */
  const plane = <T>(
    { image }: Step,
    at: number,
    before: readonly EngineValue[],
    end: (file: Open) => Promise<T>,
  ) =>
    ownValue(context, {
      key: end === finish ? key : `${key} ${at}`,
      name: at < planes.length * (passes - 1) ? `${format} levels` : `${format} file`,
      needs: [start, ...before],
      image,
      block,
      bytes: 0,
      begin([made]): Scan<T> {
        const file = given(made, Open)
        return {
          add: (tile: Tile) => attempt(file, () => file.writer.add(tile)),
          finish: () => attempt(file, () => end(file)),
        }
      },
    })
  const finish = async (file: Open): Promise<WrittenFile> => {
    await file.finish()
    const { writer, output } = file
    const bytes = output.bytes()
    const changes = [...sampleLosses(step, format, turned), ...stack.changes, ...writer.changes]
    if (dropped.size)
      changes.push(
        change(
          'METADATA_DROPPED',
          `The file keeps the samples but does not mark ${[...dropped].join(', ')} as missing.`,
        ),
      )
    if (format === 'npy' && step.southFirst) {
      const index = changes.findIndex((item) => item.code === 'POSITION_DROPPED')
      const order = 'The first row is the southern one, as in the file.'
      const position = changes[index]
      if (position) changes[index] = change('POSITION_DROPPED', `${position.message} ${order}`)
      else changes.push(change('POSITION_DROPPED', order))
    }
    return {
      ...(bytes ? { bytes } : {}),
      size: output.size,
      mimeType: mimeTypeOf(format, sink),
      width,
      height,
      ...(planes.length > 1 ? { planes: planes.length } : {}),
      output: { format },
      changes,
    }
  }
  // The first pass over a COG makes the smaller levels, which it stores before the image.
  const parts = Array.from({ length: passes }, () => planes).flat()
  let before: EngineValue[] = []
  for (const [at, part] of parts.slice(0, -1).entries())
    before = [plane(part, at, before, async () => {})]
  return plane(parts.at(-1) ?? step, parts.length - 1, before, finish)
}
