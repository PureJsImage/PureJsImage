import { throwIfAborted } from '../../abort.ts'
import {
  inspectJpeg2000,
  jpeg2000MetadataFor,
  validateContainerSize,
} from '../../codecs/jpeg2000-metadata.ts'
import { isJpeg2000 } from '../../codecs/jpeg2000-signature.ts'
import { inTurns, Turns } from '../../engine/turn.ts'
import { image } from '../../inspect/open-with.ts'
import { defaultImageLimits, validateImageDimensions, validateInputSize } from '../../limits.ts'
import { type RasterBlock, rasterSampleBytes } from '../../raster.ts'
import { bindImageSourceSignal, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { jp2Map, jp2Picture } from '../formats/jp2-map.ts'
import { ForwardRows } from '../forward-rows.ts'
import { storageCounter } from '../plane-storage.ts'
import type { ScientificReader, ScientificReaderDescriptor } from '../reader.ts'
import { sampleDisplay } from '../sample-display.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const jp2ReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/jp2',
  version: '1.2.0',
  format: 'JPEG 2000 / JP2',
  extensions: Object.freeze(['jp2', 'jph', 'jhc', 'j2c']),
  mediaTypes: Object.freeze(['image/jp2', 'image/jph', 'image/jphc']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'single',
    axes: 'xy',
    sampleType: 'uint8-or-uint16-or-int16-or-int32',
    resolutionLevels: true,
  }),
})

export const jp2Reader: ScientificReader = {
  descriptor: jp2ReaderDescriptor,
  matchesHeader: isJpeg2000,
  async openPicture(context, header, state, open, codec) {
    if (codec && (await jp2Picture(context))) {
      const photo = await image(context, header, state, codec)
      photo.native = {
        reader: jp2ReaderDescriptor.id,
        components: photo.metadata.channels ?? 1,
        open,
      }
      return photo
    }
    const document = await open()
    if (document.datasets[0]?.descriptor.spatialReference?.crs.name === 'JP2 map')
      state.note = 'This JP2 has map information that the reader cannot place on a grid.'
    return { kind: 'native', document }
  },
  async probe({ primary, signal }) {
    const { extensions, mediaTypes } = jp2ReaderDescriptor
    const match =
      primary.source.size >= 12 &&
      isJpeg2000(await readExactly(bindImageSourceSignal(primary.source, signal), 0, 12))
    return {
      confidence: match ? (resourceHasHint(primary, extensions, mediaTypes) ? 0.6 : 0.5) : 0,
      reason: match ? 'JPEG 2000 signature' : 'No JPEG 2000 signature',
    }
  },
  async open(context) {
    const {
      primary: { source },
      signal,
    } = context
    const limits = defaultImageLimits
    validateInputSize(source.size, limits)
    const input = bindImageSourceSignal(source, signal)
    const inspection = await inspectJpeg2000(input, limits)
    const { container, size, resolutionLevels } = inspection
    const image = normalizeScientificMetadataObject(jpeg2000MetadataFor(inspection))
    const { width, height, components: channels, signed, bitDepths } = container
    // One raster type must hold every component, including mixed signed and unsigned data.
    const sampleType = signed.some(Boolean)
      ? bitDepths.some((bits, i) => bits === 16 && !signed[i])
        ? 'int32'
        : 'int16'
      : bitDepths.some((bits) => bits > 8)
        ? 'uint16'
        : 'uint8'
    const pixelBytes = channels * rasterSampleBytes(sampleType)
    validateImageDimensions(width, height, 1, limits, pixelBytes)
    const reference =
      container.codestreamOffset === 0 ? undefined : await jp2Map(input, width, height)
    const colors = ['red', 'green', 'blue'] as const
    const grayBits = bitDepths[0] ?? 8
    const deepColor =
      channels > 1 &&
      sampleType !== 'uint8' &&
      (signed.some(Boolean) || bitDepths.some((bits) => bits < 16))
    const levels = []
    for (let level = 0; level < resolutionLevels; level++) {
      const scale = 2 ** level
      const across = Math.ceil(size.xSize / scale) - Math.ceil(size.xOrigin / scale)
      const down = Math.ceil(size.ySize / scale) - Math.ceil(size.yOrigin / scale)
      if (!across || !down) break
      levels.push({
        level,
        axisLengths: [
          { axisId: 'x', length: across },
          { axisId: 'y', length: down },
        ],
      })
      if (across === 1 && down === 1) break
    }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        { id: 'x', name: 'X', kind: 'index', length: width, coordinates: { type: 'index' } },
        { id: 'y', name: 'Y', kind: 'index', length: height, coordinates: { type: 'index' } },
      ],
      sampleType,
      components: bitDepths.map((_, i) => {
        const definition = container.channelDefinitions.find(
          ({ channel }) => container.channelMappings[channel]?.component === i,
        )
        if (channels === 1)
          return { id: 'grayscale', name: 'Grayscale intensity', kind: 'intensity' }
        if (!container.palette && definition) {
          if (definition.type !== 0)
            return {
              id: 'alpha',
              kind: 'alpha',
              ...(definition.type === 2 ? { associatedAlpha: true } : {}),
            }
          const color =
            container.colorSpace === 'srgb' ? colors[definition.association - 1] : undefined
          if (color) return { id: color, kind: color }
          if (container.colorSpace === 'gray') return { id: 'grayscale', kind: 'intensity' }
        }
        return { id: `component-${i}`, kind: 'scalar' }
      }),
      levels,
      ...(reference ? { spatialReference: reference } : {}),
      metadata: {
        'purejsimage:image-codec': { format: 'jp2', frame: 0, image },
      },
      capabilities: {
        regionReads: true,
        resolutionLevels: levels.length > 1,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    if (deepColor) {
      sampleDisplay.set(descriptor, {
        ranges: bitDepths.map((bits, i) => {
          const half = 2 ** (bits - 1)
          return signed[i] ? [-half, half - 1] : [0, Math.max(255, 2 * half - 1)]
        }),
      })
    } else if (channels === 1 && !signed[0] && grayBits < 8) {
      const max = 2 ** grayBits - 1
      sampleDisplay.set(descriptor, {
        note: `The file stores numbers from 0 to ${max}. They were multiplied by ${Number((255 / max).toPrecision(6))}, so white is 255.`,
      })
    }
    const counts = storageCounter()
    const rows = new ForwardRows<RasterBlock>()
    const dataset: ScientificDataset = {
      descriptor,
      storage: {
        counts,
        plane: async ({ resolutionLevel = 0 }) => {
          const [x, y] = descriptor.levels[resolutionLevel]?.axisLengths ?? []
          if (x && y) return { tile: [x.length, Math.min(32, y.length)], forward: true }
        },
      },
      async *readPlane(request) {
        const region = normalizeScientificPlaneReadRequest(descriptor, request)
        const { resolutionLevel: level, x, y, width, height, signal } = region
        const scale = 2 ** level
        const across = Math.ceil(size.xSize / scale) - Math.ceil(size.xOrigin / scale)
        const down = Math.ceil(size.ySize / scale) - Math.ceil(size.yOrigin / scale)
        async function* read(top: number, bottom: number, signal?: AbortSignal) {
          throwIfAborted(signal)
          const { codestreamSteps } = await import('../../codecs/jpeg2000-packets.ts')
          const { HtDecoder } = await import('../../codecs/jpeg2000-ht.ts')
          const { jp2Rows } = await import('../formats/jp2-rows.ts')
          const bytes = await readExactly(
            bindImageSourceSignal(source, signal),
            container.codestreamOffset,
            container.codestreamLength,
          )
          const steps = codestreamSteps(bytes, limits, { Ht: HtDecoder })
          const parsed = await inTurns(steps, new Turns(signal))
          validateContainerSize(container, parsed.size)
          counts.starts++
          const area = [scale, x, width, top, bottom] as const
          for await (const block of jp2Rows(bytes, parsed, sampleType, ...area, signal)) {
            throwIfAborted(signal)
            counts.tiles++
            yield block
          }
        }
        if (width === across) {
          yield* rows.read(level, region, down, (start, signal) => read(start, down, signal))
        } else {
          for await (const block of read(y, y + height, signal)) yield { ...block, y: block.y + y }
        }
      },
    }
    return singleDatasetDocument({
      reader: jp2ReaderDescriptor,
      context,
      datasetId: 'image',
      dataset,
      metadata: { image },
    })
  },
}
