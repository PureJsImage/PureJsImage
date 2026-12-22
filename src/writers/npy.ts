import type { SampleType } from '../engine/types.ts'
import type { Change } from '../programs/types.ts'
import type { SampleWriter, WrittenImage } from '../programs/writer.ts'
import type { ImageSink } from '../sink.ts'
import {
  allocate,
  bytesOf,
  checkImage,
  copyRows,
  sampleBytes,
  tileOrder,
  tileSize,
  type WriterOptions,
} from './tiles.ts'
import { isMap, pixelScale } from './units.ts'

const names: Readonly<Record<SampleType, string>> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '<u2',
  int16: '<i2',
  uint32: '<u4',
  int32: '<i4',
  uint64: '<u8',
  int64: '<i8',
  float32: '<f4',
  float64: '<f8',
}

/** NumPy array: the axes of the stack, then y and x, and the channels if there are several. */
export function createNpyWriter(
  sink: ImageSink,
  image: WrittenImage,
  { tile = 256 }: Pick<WriterOptions, 'tile'> = {},
): SampleWriter {
  checkImage(image)
  const grid = tileSize(tile)
  const { width, height, channels, type, axes = [] } = image
  const order = tileOrder(image, grid)
  const rows = allocate(type, Math.min(tile, height) * width * channels)
  const row = width * channels * sampleBytes(type)
  let started = false

  function header() {
    const shape = [...axes.map(({ length }) => length), height, width]
    if (channels > 1) shape.push(channels)
    const text = `{'descr': '${names[type]}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`
    const length = Math.ceil((text.length + 11) / 64) * 64
    const output = new Uint8Array(length)
    output.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0])
    new DataView(output.buffer).setUint16(8, length - 10, true)
    output.set(new TextEncoder().encode(`${text.padEnd(length - 11)}\n`), 10)
    return output
  }

  return {
    tile: grid,
    workingBytes: rows.byteLength,
    passes: 1,
    changes: lost(image),
    async add(from) {
      const { column, lastOfRow } = order.take(from)
      if (!started) await sink.write(header())
      started = true
      copyRows(from, rows.subarray(column * tile * channels), width)
      if (lastOfRow) await sink.write(bytesOf(rows).subarray(0, from.height * row))
    },
    async finish() {
      order.finish()
    },
  }
}

/** Without digits that nobody can read. */
const short = (value: number) => Number(Math.abs(value).toPrecision(6))

function lost(image: WrittenImage) {
  const changes: Change[] = []
  const { missing = [], coordinateSystem, place, description, axes = [] } = image
  if (isMap(image))
    changes.push({
      code: 'POSITION_DROPPED',
      message: `NPY holds samples only. The map position and ${coordinateSystem?.epsg ? `EPSG:${coordinateSystem.epsg}` : place.space} are not in the file.`,
    })
  const scale = pixelScale(image)
  if (scale)
    changes.push({
      code: 'UNITS_DROPPED',
      message: `NPY holds samples only. The pixel size of ${short(scale.x)} x ${short(scale.y)} ${scale.unit} is not in the file.`,
    })
  const markers = missing.filter((value) => !Number.isNaN(value))
  if (markers.length > 0)
    changes.push({
      code: 'METADATA_DROPPED',
      message: `The file does not say that ${markers.join(', ')} marks missing samples.`,
    })
  if (description || axes.length > 0)
    changes.push({
      code: 'METADATA_DROPPED',
      message: 'The description and the names of the axes are not in the file.',
    })
  return changes
}
