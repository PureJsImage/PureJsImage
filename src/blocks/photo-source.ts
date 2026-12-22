import type { ImageDecoder } from '../codec.ts'
import { blankTile } from '../engine/tile.ts'
import type { Area, Tile } from '../engine/types.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { photoGeometry } from '../inspect/geometry.ts'
import type { Session } from '../inspect/inspect.ts'
import {
  normalizedPixelFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  pixelStorage,
} from '../pixel.ts'
import type { RasterSampleType } from '../raster.ts'
import type { ScientificAxisDescriptor } from '../scientific/dataset.ts'
import { photoPlane, photoRanges, sampleType, smallerFormat } from './photo.ts'
import { RowReader } from './rows.ts'
import { pixelPlace } from './shared/align.ts'
import { orient } from './shared/orient.ts'
import {
  nativeTile,
  type PhotoDecode,
  type PlaneSelection,
  queue,
  type Source,
  type SourceSettings,
  sourceImage,
  sourceStep,
  type usesCodec,
  whiteIsZero,
} from './source.ts'
import type { Component, Range, SmallerPhoto, SmallerSize, Step } from './step.ts'

const photoComponents = (channels: number, white = false, grayCurve?: Uint8Array): Component[] =>
  channels === 1
    ? [
        {
          id: 'intensity',
          kind: 'intensity',
          missing: [],
          ...(grayCurve ? { grayCurve } : {}),
          ...(white ? { whiteIsZero: true } : {}),
        },
      ]
    : (['red', 'green', 'blue', 'alpha'] as const)
        .slice(0, channels)
        .map((kind) => ({ id: kind, kind, missing: [] }))

/** Rows of one step of a decoder that does not say how the file is stored. */
const photoRows = 16

/** The same picture at 1 / `scale` of its size, straight from the decoder. */
function smallerDecoder(decoder: ImageDecoder, scale: 8): ImageDecoder {
  const { storage } = decoder
  const width = Math.ceil(decoder.width / scale)
  const tall = Math.max(1, Math.floor((storage?.tile[1] ?? scale) / scale))
  return {
    width,
    height: Math.ceil(decoder.height / scale),
    pixelFormat: decoder.pixelFormat,
    capabilities: decoder.capabilities,
    ...(storage ? { storage: { ...storage, tile: [width, tall] } } : {}),
    decode: (request) => decoder.decode({ ...request, scaleDenominator: scale }),
  }
}

/**
 * Read a photo in the stored tiles that its decoder states. Most photos can only be decoded from
 * top to bottom, and a tile above the last one starts the decoder again.
 */
export async function photoSource(
  session: Session,
  photo: NonNullable<ReturnType<typeof usesCodec>>,
  select: PlaneSelection,
  { platform, file, keyOf, inside }: SourceSettings,
  { smaller: scale, level, jumps }: PhotoDecode,
): Promise<Source> {
  const { codec, source, metadata } = photo
  const loaded = await platform()
  const { region: _region, kind, stored: _stored, ...choice } = select
  const { signal: lifetime } = select
  if (!codec.createDecoder) throw unsupportedOperation('This codec has no pixel decoder.')
  const plane = await photoPlane(session, photo, choice)
  const { codecLimits, oneChannel } = plane
  const options = { ...plane.decoder, ...(level === undefined ? {} : { resolutionLevel: level }) }
  const made = await codec.createDecoder(source, codecLimits, options)
  // The photo pipeline would make colors of it again.
  const reduced =
    oneChannel &&
    (codec.format === 'avif' || codec.format === 'jpegxl') &&
    /^rgba?(?:8|16|f32)$/u.test(made.pixelFormat)
  const gray =
    reduced || made.pixelFormat.startsWith('gray') ? await import('./gray-photo.ts') : undefined
  const full = reduced && gray ? gray.grayDecoder(made, metadata) : made
  const decoder = scale ? smallerDecoder(full, scale) : full
  const { orientation } = plane.geometry
  const geometry =
    scale || level
      ? photoGeometry({ ...metadata, orientation, width: decoder.width, height: decoder.height })
      : plane.geometry
  const { width, height, swap, flipX, flipY } = geometry
  if (decoder.width !== (swap ? height : width) || decoder.height !== (swap ? width : height))
    throw invalidInput('The decoded picture does not match its header')
  // XYZ colors need conversion before their channels mean anything. Keep all other samples.
  const colors = pixelStorage(decoder.pixelFormat)
  const convert = colors.layout === 'planar' || /^(?:xyz|y)f32$/u.test(decoder.pixelFormat)
  const format = convert ? normalizedPixelFormat(decoder.pixelFormat) : decoder.pixelFormat
  const storage = pixelStorage(format)
  const type = sampleType(storage)
  const { channels } = storage
  const { notes, grayCurve } =
    gray && channels === 1 ? gray.grayDisplay(full, metadata) : { notes: [], grayCurve: undefined }
  const { whiteIsZero: turnedRound, expandedGrayMax = 0 } = full
  const white = expandedGrayMax > 255 && expandedGrayMax < 65535 ? expandedGrayMax : undefined
  /** The samples of the file, from what the decoder gives. */
  const samplesIn = (area: Area, channels: number, type: RasterSampleType, bytes: Uint8Array) => {
    const tile = nativeTile(area, channels, type, bytes)
    const inverted = turnedRound === 'inverted'
    return gray && channels === 1 && (white || inverted)
      ? gray.storedGray(tile, white, inverted)
      : tile
  }
  const rowBytes = decoder.width * channels * storage.bytesPerSample
  const { tile = [decoder.width, photoRows], forward = true, ahead = 0 } = decoder.storage ?? {}
  const counter = { tiles: 0, starts: 0 }
  function decode(area: Area, signal: AbortSignal | undefined) {
    const { width, height } = area
    const part = height < decoder.height || width < decoder.width ? area : {}
    const pixels = decoder.decode({
      ...part,
      counter,
      runtime: loaded.runtime,
      ...(signal ? { signal } : {}),
    })
    const converted = convert ? normalizePixelBlocks(pixels, decoder.pixelFormat, options) : pixels
    return orderedPixelBlocks(converted, width, height, format, signal)
  }
  const whole = { x: 0, y: 0, width: decoder.width, height: decoder.height }
  const rows = new RowReader(
    rowBytes,
    (y) => decode({ ...whole, y, height: decoder.height - y }, lifetime),
    jumps && decoder.capabilities.regionDecode,
  )
  /** Any rectangle, for files whose tiles can be decoded alone. */
  async function readPart(area: Area, signal?: AbortSignal) {
    const across = area.width * channels * storage.bytesPerSample
    const bytes = new Uint8Array(area.height * across)
    for await (const block of decode(area, signal)) {
      const { y, height, stride, data } = block
      for (let row = 0; row < height; row++)
        bytes.set(data.subarray(row * stride, row * stride + across), (y + row) * across)
      block.release?.()
    }
    return samplesIn(area, channels, type, bytes)
  }

  const alone = queue()
  const active = [rows]
  /** The photo pipeline makes a part of the upright photo smaller while it decodes. */
  function smaller({ width, resize }: SmallerSize, area: Area): SmallerPhoto | undefined {
    const format = smallerFormat(codec, decoder.pixelFormat, resize)
    if (!format || reduced) return
    const { channels, bytesPerSample } = pixelStorage(format)
    const type = bytesPerSample === 1 ? 'uint8' : 'uint16'
    const input = { codec, source, limits: codecLimits, options, geometry, platform: loaded }
    // The next step of rows that nobody has asked for yet.
    let next = 0
    const rows = new RowReader(width * channels * bytesPerSample, () => {
      next = 0
      counter.starts++
      return (async function* () {
        const { smallerRows } = await import('./smaller-photo.ts')
        yield* smallerRows(input, area, resize, format)
      })()
    })
    active.push(rows)
    return {
      type,
      kind: channels > 1 ? 'color' : 'values',
      tile: [width, photoRows],
      forward: true,
      components: photoComponents(channels, turnedRound !== undefined, grayCurve),
      ranges: Array.from(
        { length: channels },
        (): Range => [0, bytesPerSample === 1 ? 255 : channels === 1 ? (white ?? 65535) : 65535],
      ),
      compute: (area, _inputs, _values, signal) =>
        alone(async () => {
          const data = await rows.read(area.y, area.height, signal)
          const done = Math.ceil((area.y + area.height) / photoRows)
          counter.tiles += done - next
          next = done
          return samplesIn(area, channels, type, data)
        }),
    }
  }

  const axis = (id: string, length: number): ScientificAxisDescriptor => ({
    id,
    length,
    kind: 'space',
    coordinates: { type: 'index' },
  })
  const upright = { scaleX: 1, scaleY: 1, factorX: 1, factorY: 1, x: 0, y: 0 }
  const place = pixelPlace(file, width, height)
  const read = sourceStep(
    {
      key: keyOf(JSON.stringify(['photo', select.frame ?? 0])),
      inside,
      width: decoder.width,
      height: decoder.height,
      type,
      place,
      components: photoComponents(channels, false, grayCurve),
      layout: { ...upright, axes: [axis('x', decoder.width), axis('y', decoder.height)] },
      ranges: white
        ? [[0, white]]
        : reduced && metadata.bitDepth
          ? [[0, storage.sampleType === 'floating-point' ? 1 : 2 ** metadata.bitDepth - 1]]
          : photoRanges(decoder, storage),
    },
    {
      tile,
      forward,
      ahead,
      compute: (area, _inputs, _values, signal) =>
        forward
          ? alone(async () =>
              samplesIn(area, channels, type, await rows.read(area.y, area.height, signal)),
            )
          : readPart(area, signal),
    },
    kind,
  )
  const { frames = 1 } = photo.metadata
  const first: Step =
    frames > 1 && select.frame === undefined
      ? {
          ...read,
          advice: [
            {
              kind: 'plane',
              text: `The file has ${frames} frames, and none was chosen. This is frame 0. Choose one with "frame".`,
            },
          ],
        }
      : read
  const noted = { ...first, notes: [...first.notes, ...notes] }
  // A mask or numbered objects are no picture, so the pipeline must not blend them.
  const stored =
    kind === 'mask' || kind === 'labels'
      ? first
      : { ...(turnedRound ? whiteIsZero(noted) : noted), smaller }
  const turned = forward && (swap || flipY)
  return {
    turned,
    stored,
    regions: decoder.capabilities.regionDecode,
    readerBytes: 0,
    ...(decoder.storage ? { counts: counter } : {}),
    async close() {
      for (const rows of active) await rows.stop()
    },
    step(band) {
      if (!swap && !flipX && !flipY) return stored
      const { image } = stored
      const { forward: _forward, ahead: _ahead, tile: _tile, ...shape } = image
      return {
        ...stored,
        layout: { ...upright, axes: [axis('x', width), axis('y', height)] },
        image: sourceImage(
          {
            ...shape,
            key: `${image.key} turned`,
            width,
            height,
            // Every tile needs all rows of the file, so the tiles are as large as memory allows.
            ...(turned ? { tile: [width, Math.ceil(height * band)] } : {}),
            inputs: [image],
            needs: (area) => geometry.stored(area),
            compute(area, [tile]) {
              if (!tile) throw invalidInput('A turned photo needs its stored pixels')
              const output = blankTile(image, area)
              const { buffer } = output.data
              orient(tile, area, geometry, new Uint8Array(buffer))
              return output
            },
          },
          inside,
        ),
      }
    },
  }
}
