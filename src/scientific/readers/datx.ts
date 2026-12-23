import { unsupportedOperation } from '../../errors.ts'
import type { AbortOptions } from '../../abort.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import type { Hdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { instrument } from './instrument-array.ts'
import { indexAxis } from './microscopy-shared.ts'
import { resourceHasHint } from './shared.ts'

export const datxReaderDescriptor = Object.freeze({
  ...instrument('datx', 'Zygo DATX', ['datx']),
  version: '1.1.0',
})
// DATX stores its attributes as lists with one entry.
const textOf = (label: Hdf5Attribute | undefined) =>
  label &&
  label.dataspace.elementCount === 1 &&
  (label.datatype.kind === 'variable-string' || label.datatype.kind === 'fixed-string')
    ? hdf5StringAttributeValue(label).trim()
    : undefined
const doubleOf = (value: Hdf5Attribute | undefined) =>
  value?.dataspace.elementCount === 1 &&
  value.datatype.kind === 'float' &&
  value.datatype.format === 'binary64'
    ? new DataView(value.data.buffer, value.data.byteOffset, 8).getFloat64(
        0,
        value.datatype.byteOrder === 'little-endian',
      )
    : undefined

/** The distance between two samples in meters, when the file states it. */
const lateralStep = async (file: Hdf5File, options: AbortOptions) => {
  if ((await file.get('/Attributes', options)) === undefined) return undefined
  const names = ['Surface Data Context.Lateral Resolution', 'Data Context.Lateral Resolution']
  for (const link of await file.list('/Attributes', options)) {
    if (link.kind !== 'hard' || !link.name.startsWith('{')) continue
    const attributes = await file.attributes(
      `/Attributes/${link.name}`,
      names.flatMap((name) => [`${name}:Value`, `${name}:Unit`]),
      options,
    )
    const of = (name: string) => attributes?.find((attribute) => attribute.name === name)
    for (const name of names) {
      const step = doubleOf(of(`${name}:Value`))
      if (step !== undefined && step > 0 && textOf(of(`${name}:Unit`)) === 'Meters') return step
    }
  }
  return undefined
}

export const datxReader: ScientificReader = Object.freeze({
  descriptor: datxReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    return {
      confidence:
        resourceHasHint(
          primary,
          datxReaderDescriptor.extensions,
          datxReaderDescriptor.mediaTypes,
        ) && (await probeHdf5Signature(primary.source, context)) !== undefined
          ? 0.97
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, datxReaderDescriptor, async (file, options) => {
      const links = await file.list('/Data/Surface', options)
      const link = links[0]
      if (links.length !== 1 || link?.kind !== 'hard' || !/^\{[\da-f-]{36}\}$/iu.test(link.name))
        throw unsupportedOperation('Expected one Zygo DATX surface')
      const path = `/Data/Surface/${link.name}`
      const obj = await file.get(path, options)
      if (obj?.kind !== 'dataset') throw unsupportedOperation('Missing Zygo DATX surface')
      const { datatype, dataspace } = obj.metadata
      const [height, width] = dataspace.dimensions
      if (!width || !height || dataspace.rank !== 2 || hdf5SampleType(datatype) !== 'float64')
        throw unsupportedOperation('Expected a double precision DATX height map')
      // Heights that were not measured hold this value, usually the largest double. It is stored
      // as a list with one number.
      const attributes = await file.attributes(path, ['No Data', 'Unit'], options)
      const stated = textOf(attributes?.find(({ name }) => name === 'Unit'))
      const unit = stated === 'NanoMeters' ? 'nm' : stated
      const noDataValue = doubleOf(attributes?.find(({ name }) => name === 'No Data'))
      const step = await lateralStep(file, options)
      const place =
        step === undefined
          ? {}
          : { unit: 'm', coordinates: { type: 'linear' as const, origin: 0, step } }
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: [
          { ...indexAxis('y', height, 'space'), ...place },
          { ...indexAxis('x', width, 'space'), ...place },
        ],
        sampleType: 'float64',
        components: [{ id: 'height', kind: 'scalar', ...(unit ? { unit } : {}) }],
        ...(noDataValue === undefined ? {} : { noDataValue }),
        metadata: {},
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'any-axis-pair' },
          seriesReads: { kind: 'any-axis' },
        },
      })
      return [
        {
          id: 'height',
          name: 'Stored surface',
          dataset: new Hdf5ScientificDataset(file, [path], datatype, descriptor, 67108864),
        },
      ]
    })
  },
})
