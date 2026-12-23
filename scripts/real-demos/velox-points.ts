// Run in a clean directory with purejsimage@0.28.0 and the extracted Ti EMD.
import { readRasterSample } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { veloxEmdReader } from 'purejsimage/scientific/readers/velox-emd'

const path = process.argv[2]
if (!path) throw new Error('Pass the extracted .emd path')
const doc = await veloxEmdReader.open(await createScientificPathContext(path))
try {
  for (const { id, descriptor } of doc.datasets) {
    const axes = descriptor.axes.map((a) => [a.id, a.length])
    console.log(id, axes)
    if (id.startsWith('Spectrum')) continue
    if (!descriptor.axes.some((a) => a.id === 'frame' && a.length > 1)) continue
    const ds = await doc.openDataset(id)
    for (const [x, y] of [
      [144, 81],
      [81, 144],
      [258, 173],
      [173, 258],
    ] as const) {
      for await (const block of ds.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'frame', index: 0 }],
        x,
        y,
        width: 1,
        height: 1,
      })) {
        const { data } = block
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        console.log(x, y, readRasterSample(data, view, 0, block.format.sampleType))
        block.release?.()
      }
    }
  }
} finally {
  await doc.close?.()
}
