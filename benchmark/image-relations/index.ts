import { readFileSync, writeFileSync } from 'node:fs'
import { PictureIndex } from '../../src/locate/index.ts'
import { type Plane, pairs, read, sources } from './pairs.ts'

const [root = '', split = 'dev', dir = '', action = '', from = '0', to = '1000'] =
  process.argv.slice(2)
const { test, extra, screens } = sources(root, split === 'held')
const files = [...test, ...extra]
const cache = new Map<string, Plane>()
async function image(file: string) {
  let p = cache.get(file)
  if (!p) {
    p = await read(file)
    cache.set(file, p)
  }
  return p
}

// There are fewer than 500 originals. Make distractors from four different
// crops of non-query sources. Never paste a query source into a distractor.
async function distractor(i: number) {
  const data = new Uint8Array(384 * 384)
  for (let k = 0; k < 4; k++) {
    const file = extra[(i * (13 + k * 2) + k * 31) % extra.length]
    if (!file) throw Error('Missing distractor')
    const p = await image(file)
    const left = (i * 73) % Math.max(1, p.width - 192),
      top = (i * 47) % Math.max(1, p.height - 192)
    for (let y = 0; y < 192; y++) {
      const at = ((top + y) % p.height) * p.width + left
      data.set(p.data.subarray(at, at + 192), ((k >> 1) * 192 + y) * 384 + (k % 2) * 192)
    }
  }
  return { width: 384, height: 384, data }
}

if (action === 'add') {
  const index = new PictureIndex()
  for (let i = Number(from); i < Number(to); i++) {
    const file = files[i]
    index.add(i, file ? await image(file) : await distractor(i))
  }
  writeFileSync(`${dir}/${split}-${from}.bin`, index.save())
} else {
  for (const size of [1000, 5000]) {
    const pieces = []
    for (let i = 0; i < size; i += 500)
      pieces.push(readFileSync(`${dir}/${split}-${i}.bin`).subarray(i ? 8 : 0))
    const bytes = Buffer.concat(pieces)
    bytes.writeUInt32LE(size, 4)
    const start = performance.now()
    const index = PictureIndex.load(bytes)
    const first = test[0]
    if (!first) throw Error('Missing source')
    index.candidates(await image(first))
    console.log(
      'build',
      size,
      files.length,
      bytes.length,
      index.bytes,
      Math.round(performance.now() - start),
    )
    for (let i = Number(from); i < Math.min(test.length, Number(to)); i++) {
      const file = test[i],
        page = screens.filter((f) => f !== file)[i % (screens.length - 1)],
        other = extra[i]
      if (!file || !page || !other) throw Error('Missing file')
      for await (const pair of pairs(file, page, await image(other))) {
        if (!['crop50', 'crop25', 'screen'].includes(pair.name)) continue
        const t = performance.now()
        const rank = index.candidates(pair.part).indexOf(i) + 1
        console.log(size, i, pair.name, rank, Math.round(performance.now() - t))
      }
    }
  }
}
