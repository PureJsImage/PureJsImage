// Makes the pairs. Usage: node benchmark/changes/make.ts OUTPUT --half seen|unseen --seed-file FILE [--part folders|documents|unchanged] [--count N]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { makeFolders, makeUnchanged } from './folders.ts'
import { Random } from './random.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    half: { type: 'string', default: 'seen' },
    'seed-file': { type: 'string' },
    part: { type: 'string', default: 'folders' },
    count: { type: 'string', default: '14' },
    shard: { type: 'string', default: '0/1' },
  },
})
const [target] = positionals
const { half, part } = values
if (!target || (half !== 'seen' && half !== 'unseen'))
  throw new Error('Use make.ts OUTPUT --half seen|unseen [--part folders|documents|unchanged]')
// The seed of the unseen half is never printed.
const seed = values['seed-file'] ? Number(readFileSync(values['seed-file'], 'utf8')) : 1
const count = Number(values.count)
const [shard = 0, shards = 1] = values.shard.split('/').map(Number)
const root = resolve(target, half)
if (part === 'unchanged') {
  const made = await makeUnchanged(new Random(seed + 7), join(root, 'unchanged'), half)
  console.log(`${made} unchanged pairs`)
} else {
  for (let i = shard; i < count; i += shards) {
    const random = new Random(seed + 1000 * (i + 1))
    const name = `${part === 'folders' ? 'folder' : 'document'}-${String(i + 1).padStart(2, '0')}`
    const folder = join(root, name)
    mkdirSync(folder, { recursive: true })
    const truth =
      part === 'folders'
        ? await makeFolders(random, folder, { name, half, unchanged: i % 7 === 6 })
        : await (await import('./documents.ts')).makeDocuments(random, folder, name, half, i)
    writeFileSync(join(folder, 'truth.json'), JSON.stringify(truth, undefined, 1))
    console.log(name)
  }
  if (part === 'documents') await (await import('./documents.ts')).closeBrowser()
}
