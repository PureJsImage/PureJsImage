import { invalidInput, limitExceeded } from '../../errors.ts'
import { decoderFor } from '../../host-globals.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { attributeMap, openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export const matReaderDescriptor = Object.freeze({
  id: 'purejsimage/mat',
  version: '1.1.0',
  format: 'MATLAB v7.3',
  extensions: Object.freeze(['mat']),
  mediaTypes: Object.freeze(['application/x-matlab-data']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const signature = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  return (
    source.size >= 520 &&
    decoderFor().decode(await source.read(0, 19, context)) === 'MATLAB 7.3 MAT-file' &&
    (await probeHdf5Signature(source, {
      maxOffsets: 2,
      ...(context.signal ? { signal: context.signal } : {}),
    })) === 512
  )
}

export const matReader: ScientificReader = Object.freeze({
  descriptor: matReaderDescriptor,
  guide: { names: true },
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = matReaderDescriptor
    return {
      confidence:
        resourceHasHint(context.primary, extensions, mediaTypes) && (await signature(context))
          ? 1
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    if (!(await signature(context)))
      throw invalidInput('Expected a MATLAB 7.3 MAT-file with an HDF5 user block')
    return openHdf5Document(context, matReaderDescriptor, async (file, options, leftOut) => {
      const entries = []
      const links = await file.list('/', options)
      if (links.length > 16384) throw limitExceeded('Too many MATLAB variables')
      for (const link of links) {
        if (link.name.startsWith('#')) continue
        const path = `/${link.name}`
        if (link.kind !== 'hard') {
          leftOut.push(`${path} (${link.kind} link)`)
          continue
        }
        // Inspect the class before opening the dataset. Cells can contain object references.
        const attrs = await attributeMap(
          file,
          path,
          ['MATLAB_class', 'MATLAB_empty', 'MATLAB_sparse'],
          options,
        )
        const cls = attrs.get('MATLAB_class')
        const name = cls ? hdf5StringAttributeValue(cls) : 'missing MATLAB class'
        const reason = attrs.has('MATLAB_empty')
          ? 'empty'
          : attrs.has('MATLAB_sparse')
            ? 'sparse'
            : name
        if (!/^(?:double|single|u?int(?:8|16|32|64))$/.test(reason)) {
          leftOut.push(`${path} (${reason})`)
          continue
        }
        const object = await file.get(path, options)
        if (object?.kind !== 'dataset') {
          leftOut.push(`${path} (not an array)`)
          continue
        }
        const { datatype, dataspace } = object.metadata
        if (datatype.kind === 'compound' || !dataspace.elementCount || dataspace.rank < 2) {
          leftOut.push(
            `${path} (${datatype.kind === 'compound' ? 'compound' : 'empty or fewer than two dimensions'})`,
          )
          continue
        }
        const sampleType = hdf5SampleType(datatype)
        if (sampleType !== (name === 'double' ? 'float64' : name === 'single' ? 'float32' : name))
          throw invalidInput('MATLAB class disagrees with HDF5 data type')
        // MATLAB stores the first index contiguously. Reverse the axis mapping only.
        const axes = dataspace.dimensions.toReversed().map((length, i) => ({
          id: i === 0 ? 'row' : i === 1 ? 'column' : `dim${i + 1}`,
          length,
          kind: 'index' as const,
          coordinates: { type: 'index' as const },
        }))
        const descriptor = normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes,
          sampleType,
          components: [{ id: 'value', kind: 'scalar' }],
          metadata: { matlab: { path, class: name } },
          capabilities: {
            regionReads: true,
            resolutionLevels: false,
            planeReads: { kind: 'any-axis-pair' },
            seriesReads: { kind: 'any-axis' },
          },
        })
        entries.push({
          id: link.name,
          name: link.name,
          dataset: new Hdf5ScientificDataset(
            file,
            [path],
            datatype,
            descriptor,
            268435456,
            descriptor.axes.toReversed(),
          ),
        })
      }
      return entries
    })
  },
})
