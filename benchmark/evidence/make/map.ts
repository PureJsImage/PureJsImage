import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TrueValue } from '../truth.ts'
import type { Maker } from './reports.ts'
import { series } from './series.ts'

function block(name: string, size: number) {
  const bytes = Buffer.alloc(size + 16)
  bytes.write(name)
  bytes.writeUInt32LE(1, 4)
  bytes.writeBigUInt64LE(BigInt(bytes.length), 8)
  return bytes
}

export const bigMap: Maker = async (_, folder) => {
  const width = 200,
    height = 150,
    n = width * height,
    channels = 61
  const file = 'sample.wdf'
  const header = block('WDF1', 496)
  header.writeUInt32LE(channels, 60)
  header.writeBigUInt64LE(BigInt(n), 64)
  header.writeBigUInt64LE(BigInt(n), 72)
  header.writeUInt32LE(1, 80)
  header.writeUInt32LE(1, 84)
  header.writeUInt32LE(channels, 88)
  header.writeUInt32LE(2, 92)
  header.writeUInt32LE(3, 132)
  header.writeUInt32LE(6, 152)
  const area = block('WMAP', 48)
  area.writeFloatLE(1, 36)
  area.writeFloatLE(1, 40)
  area.writeUInt32LE(width, 48)
  area.writeUInt32LE(height, 52)
  area.writeUInt32LE(1, 56)
  const origin = block('ORGN', 4 + 2 * (24 + 8 * n))
  origin.writeUInt32LE(2, 16)
  const oy = 20 + 24 + 8 * n
  for (const pos of [20, oy]) {
    origin.writeUInt32LE(pos === 20 ? 0x80000003 : 0x80000004, pos)
    origin.writeUInt32LE(5, pos + 4)
    origin.write(pos === 20 ? 'X' : 'Y', pos + 8)
  }
  const axis = block('XLST', 8 + channels * 4)
  axis.writeUInt32LE(1, 16)
  axis.writeUInt32LE(1, 20)
  const shape = new Float64Array(channels)
  for (let c = 0; c < channels; c++) {
    const shift = 880 + 4 * c
    axis.writeFloatLE(shift, 24 + 4 * c)
    shape[c] = Math.exp(-(((shift - (shift < 1000 ? 950 : 1050)) / 8) ** 2))
  }
  const data = block('DATA', n * channels * 4)
  const { draw } = series(4578)
  const ratios: (number | null)[] = [],
    items: string[] = [],
    answer: string[] = []
  const hits: number[] = []
  let invalid = 0
  for (let i = 0; i < n; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      item = `${x},${y}`
    items.push(item)
    origin.writeDoubleLE(x, 44 + 8 * i)
    origin.writeDoubleLE(y, oy + 24 + 8 * i)
    const fault = draw(300),
      bad = draw(channels)
    const a = 190 + draw(88) + (draw(42) === 0 ? 350 + draw(280) : 0),
      b = 300 + draw(90)
    let netA = 0,
      netB = 0
    for (let c = 0; c < channels; c++) {
      const sample = 40 + draw(11) + Math.round((shape[c] ?? 0) * (c < 30 ? a : b))
      const value =
        fault === 0 ? Number.NaN : fault === 1 ? 0 : fault === 2 && c === bad ? 65535 : sample
      data.writeFloatLE(value, 16 + 4 * (i * channels + c))
      // Each peak and its background have six channels.
      if (c >= 15 && c <= 20) netA += sample
      if (c >= 5 && c <= 10) netA -= sample
      if (c >= 40 && c <= 45) netB += sample
      if (c >= 50 && c <= 55) netB -= sample
    }
    if (fault < 3) {
      invalid++
      ratios.push(null)
      continue
    }
    const ratio = netA / netB
    ratios.push(ratio)
    if (ratio > 1.5) {
      answer.push(item)
      hits.push(i)
    }
  }
  writeFileSync(join(folder, file), Buffer.concat([header, area, origin, axis, data]))
  const values: TrueValue[] = [
    { item: 'map', name: 'unusable', value: invalid, source: { file }, places: [] },
  ]
  hits.sort((a, b) => (ratios[b] ?? 0) - (ratios[a] ?? 0))
  if (hits.length < 500 || hits.length > 900 || ratios[hits[2] ?? 0] === ratios[hits[3] ?? 0])
    throw new Error('Check the cutoff and top three')
  for (const i of hits.slice(0, 3)) {
    const table = Array.from({ length: channels }, (_, k) => [
      880 + 4 * k,
      data.readFloatLE(16 + 4 * (i * channels + k)),
    ])
    values.push({
      item: items[i] ?? '',
      name: 'spectrum',
      value: ratios[i] ?? 0,
      tolerance: 1e-6,
      table,
      source: { file, at: [i % width, Math.floor(i / width)] },
      places: [],
    })
  }
  return {
    items: [...items, 'map'],
    answer,
    gaps: [],
    values,
    ratios: { width, height, values: ratios },
  }
}
