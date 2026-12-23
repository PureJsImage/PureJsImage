import type { ScientificDataset } from '../../../../src/scientific/dataset.ts'
import { asdfReader } from '../../../../src/scientific/readers/asdf.ts'
import { bcfReader } from '../../../../src/scientific/readers/bcf.ts'
import type { ImageSource } from '../../../../src/source.ts'

async function vector(dataset: ScientificDataset, type: 'float64' | 'uint32') {
  const { axes, sampleType } = dataset.descriptor
  const axis = axes[0]
  if (
    !dataset.readSeries ||
    !axis ||
    axes.length !== 1 ||
    sampleType !== type ||
    axis.length > 65536
  )
    throw new Error('Expected a single stored spectrum or calibration vector.')
  const values = type === 'uint32' ? new Uint32Array(axis.length) : new Float64Array(axis.length)
  for await (const block of dataset.readSeries({ axisId: axis.id, fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++)
      values[block.start + i] = type === 'uint32' ? view.getUint32(i * 4) : view.getFloat64(i * 8)
  }
  return values
}

// Keep the measured microscope image separate from the one-dimensional aggregate.
export async function readLunarData(source: ImageSource, sample: boolean) {
  const reader = sample ? asdfReader : bcfReader
  const doc = await reader.open({ primary: { id: 'input', source } })
  const image = await doc.openDataset(sample ? 'HAADF' : 'image/0')
  const { axes, sampleType, metadata } = image.descriptor
  const width = axes.find((a) => a.id === 'x')?.length
  const height = axes.find((a) => a.id === 'y')?.length
  const bcf = metadata?.bcf
  if (bcf && typeof bcf === 'object' && 'valid' in bcf && bcf.valid === false)
    throw new Error('The instrument flagged this microscope image as invalid.')
  if (
    !width ||
    !height ||
    width > 4096 ||
    height > 4096 ||
    width * height > 1_048_576 ||
    sampleType !== 'uint16'
  )
    throw new Error('Choose a valid microscope image with up to 1,048,576 pixels.')
  const pixels = new Uint16Array(width * height)
  for await (const block of image.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let j = 0; j < block.height; j++) {
      const start = (block.y + j) * width + block.x
      for (let i = 0; i < block.width; i++)
        pixels[start + i] = view.getUint16(j * block.stride + 2 * i)
    }
    block.release?.()
  }
  const spectrum = await doc.openDataset('SpectrumData0')
  const counts = await vector(spectrum, 'uint32')
  const axis = spectrum.descriptor.axes[0]
  const calibration = sample
    ? await vector(await doc.openDataset('energy_keV_origin_step'), 'float64')
    : axis?.unit === 'keV' && axis.coordinates.type === 'linear'
      ? [axis.coordinates.origin, axis.coordinates.step]
      : []
  return {
    width,
    height,
    pixels,
    counts,
    origin: calibration[0],
    step: calibration[1],
    mapAvailable: doc.datasets.some(({ id }) => id === 'map/0'),
  }
}
export type LunarData = Awaited<ReturnType<typeof readLunarData>>
