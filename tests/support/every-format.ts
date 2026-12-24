import type { ImageCodec } from '../../src/codec.ts'
import { allCodecs } from '../../src/codec-entries/all.ts'
import { geoReaders } from '../../src/geo/readers/all.ts'
import type { GeoRasterDocument } from '../../src/geo/readers/index.ts'
import { loadScientificBrowserReader } from '../../src/scientific/browser-reader-catalog.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { createImageCodecScientificReader } from '../../src/scientific/image-codec-reader.ts'
import type { ScientificDocument, ScientificOpenContext } from '../../src/scientific/reader.ts'
import {
  photo,
  photoPixels,
  scientificInput,
  scientificPixels,
  single,
  workload,
} from './format-inputs.ts'
import { geoInputs, type MissingPixel } from './geo-inputs.ts'

export interface FormatSample {
  id: string
  pixels: readonly number[]
  input(): Promise<ScientificOpenContext>
  open(): Promise<OpenedSample>
}

export interface OpenedSample {
  missing?: MissingPixel
  dataset: ScientificDataset
  /** Position of this dataset in the file. */
  index: number
  displayAxes: readonly [string, string] | undefined
  fixedIndices: readonly { axisId: string; index: number }[]
  x: number
  y: number
  close(): Promise<void>
}

async function select(
  doc: ScientificDocument | GeoRasterDocument,
  datasetId?: string,
  axes?: readonly [string, string],
  fixed: readonly { axisId: string; index: number }[] = [],
  x = 0,
  y = 0,
): Promise<OpenedSample> {
  try {
    const id = datasetId ?? doc.datasets[0]?.id
    if (!id) throw Error(`No dataset in ${doc.reader.id}`)
    const source = await doc.openDataset(id)
    const dataset = 'scientificDataset' in source ? source.scientificDataset : source
    const { axes: all, capabilities } = dataset.descriptor
    const first = all[0],
      second = all[1]
    const displayAxes =
      axes ??
      ('scientificDataset' in source
        ? ([
            source.descriptor.spatialDimensions.x.id,
            source.descriptor.spatialDimensions.y.id,
          ] as const)
        : capabilities.planeReads.kind === 'ordered-axis-pairs'
          ? capabilities.planeReads.pairs[0]
          : first && second
            ? ([first.id, second.id] as const)
            : undefined)
    const fixedIndices = all
      .filter((a) => !displayAxes?.includes(a.id))
      .map(({ id: axisId }) => ({
        axisId,
        index: fixed.find((i) => i.axisId === axisId)?.index ?? 0,
      }))
    return {
      dataset,
      index: doc.datasets.findIndex((item) => item.id === id),
      displayAxes,
      fixedIndices,
      x,
      y,
      async close() {
        await doc.close?.()
      },
    }
  } catch (error) {
    await doc.close?.()
    throw error
  }
}

export const everyFormat: readonly FormatSample[] = [
  ...Object.entries(scientificPixels).map(([name, pixels]) => ({
    id: `purejsimage/${name}`,
    pixels,
    input: () => scientificInput(name),
    async open() {
      const reader = await loadScientificBrowserReader(this.id)
      const selection = workload(name).selection
      const plane = selection.kind === 'plane' ? selection : undefined
      const axes = name === 'ncem-emd' ? (['dim2', 'dim1'] as const) : plane?.displayAxes
      const x = photoPixels[name] && name !== 'jp2' ? 7 : plane?.region?.x
      return select(
        await reader.open(await this.input()),
        selection.datasetId,
        axes,
        plane?.fixedIndices,
        x,
        plane?.region?.y,
      )
    },
  })),
  ...Object.entries(geoInputs).map(([name, input]) => ({
    id: `purejsimage/geo/${name}`,
    pixels: input.pixels,
    input: async () => input.input(),
    async open() {
      const reader = geoReaders.find((r) => r.descriptor.id === this.id)
      if (!reader) throw Error(this.id)
      const selected = await select(
        await reader.open(await this.input()),
        input.datasetId,
        undefined,
        [],
        input.x,
        input.y,
      )
      return input.missing ? { ...selected, missing: input.missing } : selected
    },
  })),
  ...Object.entries(photoPixels).map(([name, pixels]) => ({
    id: `purejsimage/codecs/${name}`,
    pixels,
    input: async () => single(`photo.${name}`, await photo(name)),
    async open() {
      const codec =
        name === 'heif'
          ? (await import('../../src/codec-entries/experimental/heic.ts')).experimentalHeicCodec
          : name === 'psd'
            ? (await import('../../src/codec-entries/psd.ts')).psdCodec
            : allCodecs.find((c) => c.format === name)
      if (!codec) throw Error(this.id)
      const bytes = await photo(name)
      return select(
        await codecDocument(codec, bytes),
        undefined,
        undefined,
        [],
        name === 'jp2' || name === 'heif' ? 0 : 7,
      )
    },
  })),
]

export async function codecDocument(codec: ImageCodec, bytes: Uint8Array) {
  return createImageCodecScientificReader({
    codec,
    descriptor: {
      id: `purejsimage/codecs/${codec.format}`,
      format: codec.format,
      version: '1.0.0',
      extensions: [],
      mediaTypes: [],
      capabilities: {},
    },
  }).open(single(`photo.${codec.format}`, bytes))
}
