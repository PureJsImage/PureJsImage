import { basename } from 'node:path'
import { FileSource } from 'purejsimage'
import { createMlaXpointsReader } from 'purejsimage/scientific/readers/mla-xpoints'

const [, , input = 'points.xpoints', companion = 'points.jkf', row = '1'] = process.argv
const index = Number(row)
const name = basename(companion)
const reader = createMlaXpointsReader({ jkf: { name } })
const doc = await reader.open({
  primary: { id: 'points', source: await FileSource.open(input) },
  companions: {
    async resolve(request) {
      if (request.kind === 'role' && request.relativeName === name)
        return { id: 'links', name, source: await FileSource.open(companion) }
    },
  },
})
try {
  const fixedIndices = [{ axisId: 'record', index }]
  const points = await doc.openDataset('points')
  const spectra = await doc.openDataset('spectra')
  if (!points.readSeries || !spectra.readSeries) throw new Error('Expected two record tables')
  const fields: number[] = []
  for await (const block of points.readSeries({ axisId: 'field', fixedIndices })) {
    const v = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) fields.push(v.getFloat64(8 * i))
  }
  let total = 0,
    bins = 0
  for await (const block of spectra.readSeries({ axisId: 'energy', fixedIndices })) {
    const v = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) {
      const count = block.format.sampleType === 'uint16' ? v.getUint16(2 * i) : v.getUint32(4 * i)
      if (count === spectra.descriptor.noDataValue) continue
      total += count
      bins++
    }
  }
  if (fields[6] !== bins) throw new Error('Unexpected length')
  console.log(JSON.stringify({ index, fields, bins, total }))
} finally {
  await doc.close?.()
}
