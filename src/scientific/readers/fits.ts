import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
  ScientificStorage,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from '../dataset.ts'
import { toScientificDataset } from '../dataset-adapters.ts'
import type { FitsDocument, FitsHdu, FitsOpenOptions } from '../formats/fits.ts'
import { openFits } from '../formats/fits.ts'
import { probeFitsGzip } from '../formats/fits-compression.ts'
import { storageCounter } from '../plane-storage.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { createScientificDatasetIdentity, identifyScientificDataset } from '../reader.ts'
import { noDataFields } from '../scalar-no-data.ts'
import { resourceHasHint } from './shared.ts'

export type {
  FitsDataset,
  FitsDocument,
  FitsHdu,
  FitsHeaderCard,
  FitsHeaderValue,
  FitsOpenOptions,
} from '../formats/fits.ts'
export type {
  FitsComplex,
  FitsTable,
  FitsTableCell,
  FitsTableColumn,
  FitsTableReadOptions,
  FitsTableRow,
  FitsTableValue,
} from '../formats/fits-tables.ts'
export { openFits }

const fitsCardBytes = 80

export const fitsReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/fits',
  version: '1.1.0',
  format: 'FITS',
  extensions: Object.freeze(['fits', 'fit', 'fts', 'fz', 'gz']),
  mediaTypes: Object.freeze(['application/fits', 'image/fits']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const hasFitsSignature = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength !== fitsCardBytes) return false
  let text = ''
  for (const byte of bytes) {
    if (byte < 0x20 || byte > 0x7e) return false
    text += String.fromCharCode(byte)
  }
  return text.startsWith('SIMPLE  =')
}

const cardString = (hdu: FitsHdu, keyword: string): string | undefined => {
  const value = hdu.cards.find((card) => card.kind === 'value' && card.keyword === keyword)?.value
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const hduMetadata = (hdu: FitsHdu) => ({
  index: hdu.index,
  primary: hdu.primary,
  bitpix: hdu.bitpix,
  dimensions: hdu.dimensions,
  dataByteOffset: hdu.dataByteOffset,
  dataByteLength: hdu.dataByteLength,
  ...(hdu.extensionType === undefined ? {} : { extensionType: hdu.extensionType }),
  ...(hdu.compression === undefined ? {} : { compression: hdu.compression }),
  ...(hdu.tileDimensions === undefined ? {} : { tileDimensions: hdu.tileDimensions }),
  cards: hdu.cards.map((card) =>
    typeof card.value === 'bigint'
      ? { ...card, value: { kind: 'integer', decimal: card.value.toString() } }
      : card,
  ),
})

const fitsAxisKind = (name: string | undefined, index: number) => {
  const normalized = name?.toUpperCase() ?? ''
  if (/TIME|UTC|MJD/u.test(normalized)) return 'time' as const
  if (/FREQ|WAVE|ENER|VELO|VRAD|VOPT/u.test(normalized)) return 'spectral' as const
  return index < 2 ? ('space' as const) : ('other' as const)
}

// Longitudes and latitudes of FITS WCS paper II.
const skyAxis = /^(?:RA--|DEC-|.LON|.LAT|..LN|..LT)-/u

// Only independent linear axes can be represented in the ranked descriptor.
// Parse their scale factors once, leaving full sky projections to astronomy.
const linearAxes = (hdu: FitsHdu) => {
  const values = new Map<string, number>()
  const coupled = new Set<number>()
  let matrix: string | undefined
  for (const { keyword, value } of hdu.cards) {
    const match = /^(CD|PC)([1-9]\d{0,2})_([1-9]\d{0,2})$/u.exec(keyword)
    if (match) {
      const [, kind, row, column] = match
      if (matrix && matrix !== kind) return
      matrix = kind
      if (row !== column && value !== 0) {
        coupled.add(Number(row))
        coupled.add(Number(column))
      }
    } else {
      // Never fall back to CDELT for a legacy or malformed matrix.
      if (/^(?:CD|PC)(?:\d+_\d+|\d{6})$/u.test(keyword)) return
      if (!/^(?:(?:CRVAL|CRPIX|CDELT|CROTA)\d+|WCSAXES)$/u.test(keyword)) continue
    }
    const number = typeof value === 'number' ? value : Number.NaN
    if (values.has(keyword) && values.get(keyword) !== number) return
    values.set(keyword, number)
  }
  const axes = values.get('WCSAXES') ?? 999
  if (!Number.isInteger(axes) || axes > 999) return

  /**
   * The size of a pixel on the sky is the length of its column in the matrix. The image can be
   * turned, so the coordinate is the distance from the reference pixel and no right ascension.
   */
  const pixelScale = (pixelAxis: number) => {
    const keys: string[] = []
    const units = new Set<string>()
    let sum = 0
    for (let axis = 1; axis <= Math.min(axes, hdu.dimensions.length); axis++) {
      const element = `${matrix ?? 'PC'}${axis}_${pixelAxis}`
      const delta = `CDELT${axis}`
      const factor = values.get(element) ?? (matrix !== 'CD' && axis === pixelAxis ? 1 : 0)
      const scale = factor * (matrix === 'CD' ? 1 : (values.get(delta) ?? 1))
      if (scale === 0) continue
      if (!skyAxis.test(cardString(hdu, `CTYPE${axis}`) ?? '')) return
      units.add(cardString(hdu, `CUNIT${axis}`) ?? 'deg')
      keys.push(...[matrix === 'CD' ? '' : delta, element].filter((key) => values.has(key)))
      sum += scale * scale
    }
    const step = Math.sqrt(sum)
    const [unit, ...others] = units
    if (!keys.length || !unit || others.length || !Number.isFinite(step) || step === 0) return
    const origin = (1 - (values.get(`CRPIX${pixelAxis}`) ?? 1)) * step
    if (!Number.isFinite(origin)) return
    return {
      coordinates: { type: 'linear' as const, origin, step },
      unit,
      name: pixelAxis === 1 ? 'X offset' : pixelAxis === 2 ? 'Y offset' : `Offset ${pixelAxis}`,
      formula: 'fits-pixel-scale-v1',
      keys: [`CRPIX${pixelAxis}`, ...keys].filter((key) => values.has(key)),
    }
  }

  return (axis: number, name: string) => {
    if (skyAxis.test(name)) return pixelScale(axis)
    if (axis > axes || coupled.has(axis) || values.has(`CROTA${axis}`) || /^....-/u.test(name))
      return
    const reference = values.get(`CRVAL${axis}`)
    const referencePixel = values.get(`CRPIX${axis}`)
    if (reference === undefined || referencePixel === undefined) return
    // CD replaces CDELT. PC scales CDELT, with both defaulting to one.
    const keys = (
      matrix === 'CD' ? [`CD${axis}_${axis}`] : [`CDELT${axis}`, `PC${axis}_${axis}`]
    ).filter((key) => values.has(key))
    if (matrix === 'CD' && keys.length === 0) return
    const step = keys.reduce((scale, key) => scale * (values.get(key) ?? 1), 1)
    const origin = reference + (1 - referencePixel) * step
    if (!Number.isFinite(origin) || !Number.isFinite(step) || step === 0) return
    const unit = cardString(hdu, `CUNIT${axis}`)
    return {
      coordinates: { type: 'linear' as const, origin, step },
      ...(unit === undefined ? {} : { unit }),
      name,
      formula: 'fits-linear-wcs-v1',
      keys: [`CRVAL${axis}`, `CRPIX${axis}`, ...keys, `CUNIT${axis}`],
    }
  }
}

const fitsAxis = (
  hdu: FitsHdu,
  index: number,
  length: number,
  resourceId: string,
  calibrate: ReturnType<typeof linearAxes>,
): ScientificAxisDescriptor => {
  const sourceAxis = index + 1
  const id = index === 0 ? 'x' : index === 1 ? 'y' : `axis-${sourceAxis}`
  const fallbackName = index === 0 ? 'X' : index === 1 ? 'Y' : `Axis ${sourceAxis}`
  const name = cardString(hdu, `CTYPE${sourceAxis}`) ?? fallbackName
  const linear = calibrate?.(sourceAxis, name)
  return {
    id,
    name: linear?.name ?? name,
    kind: fitsAxisKind(name, index),
    length,
    coordinates: linear?.coordinates ?? { type: 'index' },
    // A unit without a step would say that a pixel is one unit wide.
    ...(linear
      ? {
          ...(linear.unit === undefined ? {} : { unit: linear.unit }),
          calibration: {
            kind: 'derived',
            resourceId,
            locator: `fits:hdu:${hdu.index}/header:${linear.keys.join(',')}`,
            formula: linear.formula,
          } as const,
        }
      : {}),
  }
}

class FitsRankedDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #document: FitsDocument
  readonly #hdu: FitsHdu
  readonly #counts = storageCounter()
  readonly storage: ScientificStorage = {
    counts: this.#counts,
    plane: async ({ fixedIndices = [] }) => {
      const higher = this.#hdu.dimensions
        .slice(2)
        .map((_, i) => fixedIndices.find(({ axisId }) => axisId === `axis-${i + 3}`)?.index ?? 0)
      return (await this.#document.openImageSlice(this.#hdu.index, higher)).storage?.({
        z: 0,
        t: 0,
      })
    },
  }

  private constructor(
    document: FitsDocument,
    hdu: FitsHdu,
    descriptor: NormalizedScientificDatasetDescriptor,
  ) {
    this.#document = document
    this.#hdu = hdu
    this.descriptor = descriptor
  }

  static async create(
    document: FitsDocument,
    hdu: FitsHdu,
    resourceId: string,
  ): Promise<FitsRankedDataset> {
    const zeros = hdu.dimensions.slice(2).map(() => 0)
    const slice = toScientificDataset(await document.openImageSlice(hdu.index, zeros))
    const calibrate = linearAxes(hdu)
    const axes = hdu.dimensions.map((length, index) =>
      fitsAxis(hdu, index, length, resourceId, calibrate),
    )
    if (axes.length === 1) axes.push(fitsAxis(hdu, 1, 1, resourceId, calibrate))
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType: slice.descriptor.sampleType,
      components: slice.descriptor.components,
      ...noDataFields(slice.descriptor),
      metadata: { ...slice.descriptor.metadata, 'purejsimage:fits': hduMetadata(hdu) },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    return new FitsRankedDataset(document, hdu, descriptor)
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    // Normalization enforces XY and orders the remaining indices by descriptor axis.
    const higherIndices = normalized.fixedIndices.map(({ index }) => index)
    const slice = await this.#document.openImageSlice(this.#hdu.index, higherIndices)
    const { x, y, width, height, signal } = normalized
    yield* slice.readPlane({
      z: 0,
      t: 0,
      x,
      y,
      width,
      height,
      counter: this.#counts,
      ...(signal ? { signal } : {}),
    })
  }
}

/** Configure FITS input and decode limits once for the registry. */
export const createFitsReader = (
  options: Readonly<Omit<FitsOpenOptions, 'signal'>> = {},
): ScientificReader => {
  const limits = Object.freeze({ ...options })
  return Object.freeze({
    descriptor: fitsReaderDescriptor,
    guide: { names: true },
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const source = context.primary.source
      const options = context.signal === undefined ? {} : { signal: context.signal }
      const prefix = await source.read(0, fitsCardBytes, options)
      const compressed = prefix[0] === 0x1f && prefix[1] === 0x8b
      const card = compressed
        ? await probeFitsGzip(
            await source.read(0, Math.min(4096, source.size), options),
            context.signal,
          )
        : prefix
      if (!card || !hasFitsSignature(card)) {
        return Object.freeze({ confidence: 0, reason: 'FITS SIMPLE card is absent' })
      }
      const hinted = resourceHasHint(
        context.primary,
        fitsReaderDescriptor.extensions,
        fitsReaderDescriptor.mediaTypes,
      )
      return Object.freeze({
        confidence: hinted ? 1 : 0.99,
        reason: hinted ? 'FITS signature and resource hint match' : 'FITS signature matches',
      })
    },
    async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
      throwIfAborted(context.signal)
      const fits = await openFits(
        context.primary.source,
        context.signal === undefined ? limits : { ...limits, signal: context.signal },
      )
      const supported = fits.hdus.filter(({ canOpenScientificRaster }) => canOpenScientificRaster)
      if (supported.length === 0) {
        const refused = fits.hdus.find(
          ({ bitpix, compression, dimensions, extensionType }) =>
            compression !== undefined ||
            (bitpix === 64 &&
              dimensions.length > 0 &&
              (extensionType === undefined || extensionType === 'IMAGE')),
        )
        // This raises the reason why the image cannot be opened.
        if (refused)
          await fits.openImageSlice(
            refused.index,
            refused.dimensions.slice(2).map(() => 0),
          )
      }
      const entries = await Promise.all(
        supported.map(async (hdu) => {
          const id = `hdu-${hdu.index}`
          const identity = await createScientificDatasetIdentity({
            reader: fitsReaderDescriptor,
            datasetId: id,
            resources: [context.primary],
          })
          const dataset = identifyScientificDataset(
            await FitsRankedDataset.create(fits, hdu, context.primary.id),
            identity,
          )
          return Object.freeze({
            id,
            name:
              cardString(hdu, 'EXTNAME') ??
              (hdu.primary ? 'Primary image' : `Image HDU ${hdu.index}`),
            dataset,
            identity,
          })
        }),
      )
      throwIfAborted(context.signal)
      return Object.freeze({
        reader: Object.freeze({
          id: fitsReaderDescriptor.id,
          version: fitsReaderDescriptor.version,
        }),
        format: fitsReaderDescriptor.format,
        metadata: Object.freeze({ hduCount: fits.hdus.length }),
        datasets: Object.freeze(
          entries.map(({ id, name, dataset, identity }) =>
            Object.freeze({ id, name, descriptor: dataset.descriptor, identity }),
          ),
        ),
        async openDataset(id: string, options?: Readonly<AbortOptions>) {
          throwIfAborted(options?.signal ?? context.signal)
          const entry = entries.find((candidate) => candidate.id === id)
          if (entry === undefined) throw invalidInput(`Unknown FITS dataset ${id}`)
          return entry.dataset
        },
      })
    },
  })
}

export const fitsReader = createFitsReader()
