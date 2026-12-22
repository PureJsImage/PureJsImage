import { change } from '../../convert/report.ts'
import type { EngineValue, Scan, Tile } from '../../engine/types.ts'
import { limitExceeded } from '../../errors.ts'
import type { PreviewPlatform } from '../../inspect/preview.ts'
import type { Change } from '../../programs/types.ts'
import type { SampleWriter, WrittenImage } from '../../programs/writer.ts'
import { type ImageSink, Uint8ArraySink } from '../../sink.ts'
import { createSampleWriter } from '../../writers/index.ts'
import { lengthUnit } from '../../writers/units.ts'
import { onlyDown } from '../shared/north-up.ts'
import { northFirst } from '../shared/turn.ts'
import { type Context, given, imageBytes, ownValue, type Step } from '../step.ts'
import { northMessage, pixelSize } from './changes.ts'
import type { WrittenFile } from './file.ts'
import { numberOf, onceOnly } from './once.ts'

type SampleFormat = 'tiff' | 'cog' | 'npy'

/** A file that is being written, and how many bytes it has. */
class Open {
  readonly writer: SampleWriter
  readonly output: Counted
  constructor(writer: SampleWriter, output: Counted) {
    this.writer = writer
    this.output = output
  }
}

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

/** Size of a pixel in a unit of length. */
function lengthOf({ layout: { axes } }: Step): WrittenImage['pixelSize'] {
  const [{ unit, coordinates: x }, { unit: other, coordinates: y }] = axes
  if (!unit || unit !== other || !lengthUnit(unit)) return
  if (x.type !== 'linear' || y.type !== 'linear') return
  return { unit, x: Math.abs(x.step), y: Math.abs(y.step) }
}

/** What the file cannot say, besides the changes that its writer reports. */
function lost(step: Step, format: SampleFormat, turned: boolean): Change[] {
  const { map, image, components } = step
  const { unit, conversion } = components.find((item) => item.unit || item.conversion) ?? {}
  const own = !map && !lengthUnit(image.place.space) && !lengthOf(step)
  const size = own ? pixelSize(step) : undefined
  return [
    ...(turned ? [northMessage] : []),
    ...(format === 'npy' && step.southFirst
      ? [change('POSITION_DROPPED', 'The first row is the southern one, as in the file.')]
      : []),
    ...(map && !map.straight
      ? [
          change(
            'POSITION_DROPPED',
            'The pixels of this file are not an even grid along the axes of its map. The output has no position.',
          ),
        ]
      : []),
    ...(size ? [change('UNITS_DROPPED', `The pixel size of ${size} was left out.`)] : []),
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

/** A file that holds the samples as numbers. NPY keeps the rows in the order of the file. */
export async function samplesOf(
  context: Context,
  input: Step,
  format: SampleFormat,
  sink: ImageSink | undefined,
  { runtime }: PreviewPlatform,
): Promise<EngineValue<WrittenFile>> {
  const turned = input.southFirst === true && format !== 'npy' && !onlyDown(input.image)
  const step = turned ? northFirst(context, input) : input
  const { image, map } = step
  const { width, height, channels, type, kind, place, missing } = image
  // A turned grid must not look like a straight one, and other units are no coordinate system.
  const straight = map ? map.straight : !step.layout.swapped && lengthUnit(place.space)
  const size = map || straight ? undefined : lengthOf(step)
  const written: WrittenImage = {
    width,
    height,
    channels,
    type,
    kind,
    place: straight ? place : { space: 'pixels', x: 0, y: 0, stepX: 1, stepY: 1 },
    ...(size ? { pixelSize: size } : {}),
    ...(missing ? { missing } : {}),
    ...(step.components[0]?.whiteIsZero ? { whiteIsZero: true } : {}),
    ...(step.components.some(({ unit, conversion }) => unit || conversion)
      ? {
          conversions: step.components.map(
            ({ unit, conversion = { scale: 1, offset: 0, ...(unit ? { unit } : {}) } }) =>
              conversion,
          ),
        }
      : {}),
    ...(map?.straight && (map.epsg || map.wkt)
      ? {
          coordinateSystem: {
            ...(map.epsg ? { epsg: map.epsg } : {}),
            ...(map.wkt ? { wkt: map.wkt } : {}),
          },
        }
      : {}),
  }
  const create = (target: ImageSink) => createSampleWriter(format, target, written, { runtime })
  // The writer says how it wants its tiles, before anything is written.
  const wanted = await create(sink ?? new Uint8ArraySink())
  const { passes, workingBytes } = wanted
  const [block] = wanted.tile
  const key = `${image.key}:${format} file${sink ? ` to sink ${numberOf(sink)}` : ''}`
  const open = onceOnly(sink)

  const scan = <T>(start: () => Promise<Open>, end: (file: Open) => Promise<T>): Scan<T> => {
    let file: Promise<Open> | undefined
    const ready = () => {
      file ??= start()
      return file
    }
    const attempt = async <R>(work: (file: Open) => Promise<R>) => {
      const found = await ready()
      try {
        return await work(found)
      } catch (error) {
        await found.output.abort(error).catch(() => {})
        throw error
      }
    }
    return {
      add: (tile: Tile) => attempt(({ writer }) => writer.add(tile)),
      finish: () => attempt(end),
      stop() {
        const reason = limitExceeded('The file is no longer needed.')
        file?.then(({ output }) => output.abort(reason)).catch(() => {})
      },
    }
  }
  const begin = async () => {
    const output = new Counted(open() ?? new Uint8ArraySink())
    return new Open(await create(output), output)
  }
  const finish = async ({ writer, output }: Open): Promise<WrittenFile> => {
    await writer.finish()
    await output.close()
    const bytes = output.bytes()
    return {
      ...(bytes ? { bytes } : {}),
      size: output.size,
      mimeType: format === 'npy' ? 'application/octet-stream' : 'image/tiff',
      width,
      height,
      output: { format },
      changes: [...lost(step, format, turned), ...writer.changes],
    }
  }
  const common = { image, block, bytes: 0 }
  const memory = workingBytes + (sink ? 0 : 2 * imageBytes(image))
  if (passes === 1)
    return ownValue(context, {
      ...common,
      key,
      name: `${format} file`,
      needs: [],
      bytes: memory,
      begin: () => scan(begin, finish),
    })
  // The first pass makes the smaller levels, which a COG stores before the image.
  const levels = ownValue(context, {
    ...common,
    key: `${key} levels`,
    name: `${format} levels`,
    needs: [],
    bytes: memory,
    begin: () => scan(begin, async (file) => file),
  })
  return ownValue(context, {
    ...common,
    key,
    name: `${format} file`,
    needs: [levels],
    begin: ([file]) => scan(async () => given(file, Open), finish),
  })
}
