import type { AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { decoderFor } from '../../host-globals.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import type { Hdf5File } from '../formats/hdf5-file.ts'
import {
  attributeMap,
  createHdf5ContainerReader,
  imageDataset,
  type Level,
} from '../formats/hdf5-reader.ts'

// Imaris stores some attributes as arrays of one-byte ASCII strings.
const textOf = (attr: Hdf5Attribute) =>
  attr.datatype.kind === 'fixed-string' && attr.datatype.byteLength === 1
    ? decoderFor().decode(attr.data).replace(/\0+$/, '')
    : hdf5StringAttributeValue(attr)
const lengthOf = (attr: Hdf5Attribute | undefined, max: number) => {
  if (!attr) return max
  const n = Number(textOf(attr))
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw invalidInput('Invalid Imaris image size')
  return n
}

/** The extents of an image reach from the outer edge of its first sample to that of its last one. */
const placesOf = async (file: Hdf5File, options: AbortOptions) => {
  const names = ['ExtMin2', 'ExtMax2', 'ExtMin1', 'ExtMax1', 'ExtMin0', 'ExtMax0']
  const attrs = await attributeMap(file, '/DataSetInfo/Image', [...names, 'Unit'], options)
  const extents = names.map((name) => {
    const attr = attrs.get(name)
    return attr && textOf(attr).trim() ? Number(textOf(attr)) : Number.NaN
  })
  const label = attrs.get('Unit')
  const stored = label ? textOf(label).trim() : ''
  // Imaris works in micrometers and often leaves the unit empty.
  const unit = stored === '' || stored === 'um' ? 'µm' : stored
  return (length: number, index: number) => {
    const start = extents[2 * index] ?? Number.NaN
    const step = ((extents[2 * index + 1] ?? Number.NaN) - start) / length
    return step > 0 && Number.isFinite(step)
      ? { unit, coordinates: { type: 'linear' as const, origin: start + step / 2, step } }
      : undefined
  }
}

const imagesOf = async (file: Hdf5File, options: AbortOptions) => {
  let visited = 0
  const numbered = async (path: string, name: string) => {
    const found: { path: string; index: number }[] = []
    for (const link of await file.list(path, options)) {
      if (++visited > 16384) throw limitExceeded('Imaris enumeration exceeds 16384 links')
      const index = link.name.startsWith(`${name} `) ? link.name.slice(name.length + 1) : ''
      if (link.kind === 'hard' && /^\d+$/.test(index))
        found.push({ path: `${path}/${link.name}`, index: Number(index) })
    }
    return found
  }
  const pyramids = new Map<string, Map<number, Level>>()
  for (const level of await numbered('/DataSet', 'ResolutionLevel'))
    for (const time of await numbered(level.path, 'TimePoint'))
      for (const channel of await numbered(time.path, 'Channel')) {
        const object = await file.get(`${channel.path}/Data`, options)
        if (object?.kind !== 'dataset') continue
        const { dimensions, rank } = object.metadata.dataspace
        if (rank !== 3) throw unsupportedOperation('Imaris Data arrays must have rank three')
        const names = ['ImageSizeZ', 'ImageSizeY', 'ImageSizeX']
        const attrs = await attributeMap(file, channel.path, names, options)
        const id = `TimePoint ${time.index}/Channel ${channel.index}`
        const levels = pyramids.get(id) ?? new Map<number, Level>()
        if (levels.has(level.index)) throw invalidInput('Repeated Imaris level')
        const shape = dimensions.map((max, i) => lengthOf(attrs.get(names[i] ?? ''), max))
        levels.set(level.index, { object, shape })
        pyramids.set(id, levels)
      }
  if (pyramids.size === 0) return []
  const place = await placesOf(file, options)
  return [...pyramids]
    .map(([id, map]) => {
      const levels = Array.from({ length: map.size }, (_, index) => {
        const level = map.get(index)
        if (!level) throw invalidInput('Missing Imaris resolution level')
        return level
      })
      return imageDataset(file, id, levels, {}, true, {}, {}, place)
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export const imsReader = createHdf5ContainerReader(
  'ims',
  'Imaris IMS',
  ['ims'],
  ['application/x-imaris'],
  '1.2.0',
  imagesOf,
)
export const imsReaderDescriptor = imsReader.descriptor
