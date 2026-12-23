import { FileSource } from 'purejsimage'
import { prepareSpectralWindows, ScientificReaderRegistry } from 'purejsimage/scientific'
import { tofwerkReader } from 'purejsimage/scientific/readers/tofwerk'

const [, , file = 'fibtof.h5', column = '2', row = '1'] = process.argv
const x = Number(column),
  y = Number(row)
const doc = await new ScientificReaderRegistry([tofwerkReader]).open({
  primary: { id: 'scan', source: await FileSource.open(file) },
  hdf5ChunkCacheBytes: 96 * 1024,
})
try {
  const data = await doc.openDataset('peaks')
  if (!data.readSeries) throw new Error('Expected a depth profile')
  const profile: number[] = []
  // The first mass bin, at most ten sputter slices.
  const depth = data.descriptor.axes.find((axis) => axis.id === 'depth')
  if (!depth) throw new Error('Missing depth axis')
  for await (const block of data.readSeries({
    axisId: 'depth',
    start: 0,
    length: Math.min(10, depth.length),
    fixedIndices: [
      { axisId: 'x', index: x },
      { axisId: 'y', index: y },
      { axisId: 'mass', index: 0 },
    ],
  })) {
    try {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < block.length; i++) profile.push(view.getFloat32(4 * i))
    } finally {
      block.release?.()
    }
  }
  const job = prepareSpectralWindows(data, {
    spectralAxis: 'mass',
    unit: 'Da',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'depth', index: 2 }],
      x,
      y,
      width: 1,
      height: 1,
    },
    windows: [{ name: 'twoToThree', from: 2, to: 3, reduction: 'sum' }],
  })
  for await (const tile of job.read()) {
    try {
      if (!tile.valid[0]) throw new Error('Missing peak value')
      console.log(JSON.stringify({ x, y, profile, twoToThree: tile.data[0] }))
    } finally {
      tile.release()
    }
  }
} finally {
  await doc.close?.()
}
