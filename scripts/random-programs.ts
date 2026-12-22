/**
 * Try random programs on many files. Nothing here is part of a pull request check.
 *
 *   node scripts/random-programs.ts [--seed 7] [--programs 3] [--side 700] [--minutes 20]
 *     [--corpus ../PureJsImage-corpus] [--filter lif] [--part 0/4]
 *   node scripts/random-programs.ts --repeat failure.json
 *
 * Without --seed it takes the date. Each failure is one line of JSON that --repeat accepts.
 */
import { existsSync, globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { inspect } from '../src/inspect/node.ts'
import { everyFormat } from '../tests/support/every-format.ts'
import { blocksEngine, type TestInput } from '../tests/support/programs/engine.ts'
import {
  type Failure,
  type RandomFile,
  repeat,
  seeded,
  seedOf,
  tryRandomProgram,
} from '../tests/support/programs/random.ts'
import { customBlocks, planeOf, randomFiles } from '../tests/support/programs/random-files.ts'

const today = Number(new Date().toISOString().slice(0, 10).replaceAll('-', ''))
const { values: options } = parseArgs({
  options: {
    seed: { type: 'string', default: String(today) },
    programs: { type: 'string', default: '3' },
    side: { type: 'string', default: '700' },
    minutes: { type: 'string', default: '20' },
    corpus: { type: 'string' },
    filter: { type: 'string', default: '' },
    part: { type: 'string', default: '0/1' },
    repeat: { type: 'string' },
  },
})
const engine = blocksEngine(customBlocks)
const seed = Number(options.seed)

/** Files are opened one after another, because the corpus is larger than the memory. */
type Entry = readonly [id: string, file: () => Promise<RandomFile | undefined>]

const inspected = async (id: string, input: TestInput) => {
  const { data, name, companions } = input
  const found = await inspect(data, { name, ...(companions ? { companions } : {}) })
  return planeOf(engine, id, input, found, seeded(seedOf(id, seed)))
}

function corpusEntries(root: string) {
  return globSync('catalog/cases/**/*.json', { cwd: root })
    .sort()
    .flatMap((path): Entry[] => {
      const item: unknown = JSON.parse(readFileSync(join(root, path), 'utf8'))
      if (typeof item !== 'object' || item === null || !('id' in item) || !('layout' in item))
        return []
      const { id, layout } = item
      if (typeof id !== 'string' || typeof layout !== 'object' || layout === null) return []
      if (!('entrypoint' in layout) || typeof layout.entrypoint !== 'string') return []
      const data = join(root, '.cache/materialized', id, layout.entrypoint)
      if (id.startsWith('negative/') || !existsSync(data)) return []
      return [[id, () => inspected(id, { name: layout.entrypoint as string, data })]]
    })
}

const entries: readonly Entry[] = [
  ...randomFiles().map((file): Entry => [file.id, async () => file]),
  ...everyFormat.map(
    ({ id, input }): Entry => [
      id,
      async () => {
        const { primary, companions } = await input()
        const name = primary.name ?? id
        return inspected(id, { name, data: primary.source, ...(companions ? { companions } : {}) })
      },
    ],
  ),
  ...(options.corpus ? corpusEntries(options.corpus) : []),
]

if (options.repeat) {
  const failure: Failure = JSON.parse(readFileSync(options.repeat, 'utf8'))
  const file = await entries.find(([id]) => id === failure.file)?.[1]()
  if (!file) throw Error(`There is no file "${failure.file}". Pass --corpus for a corpus file.`)
  const again = await repeat(engine, file, failure)
  console.log(again.length ? JSON.stringify(again[0], undefined, 2) : 'It passes now.')
  process.exit(again.length ? 1 : 0)
}

const [part = 0, parts = 1] = options.part.split('/').map(Number)
const end = performance.now() + Number(options.minutes) * 60_000
const counts = { files: 0, programs: 0, failures: 0, refused: 0, unopened: 0, 'no image': 0 }
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
let left = 0
for (const [index, [id, open]] of entries.entries()) {
  if (index % parts !== part || !id.includes(options.filter)) continue
  if (performance.now() > end) {
    left++
    continue
  }
  let file: RandomFile | undefined
  try {
    file = await open()
  } catch (error) {
    counts.unopened++
    console.log(JSON.stringify({ file: id, unopened: message(error) }))
    continue
  }
  if (!file) {
    counts['no image']++
    continue
  }
  counts.files++
  const start = performance.now()
  for (let program = 0; program < Number(options.programs); program++) {
    const random = seeded(seedOf(id, seed + program))
    const { failures, refused } = await tryRandomProgram(engine, file, {
      random,
      side: Number(options.side),
    })
    counts.programs++
    counts.failures += failures.length
    counts.refused += refused.length
    for (const failure of failures) console.log(JSON.stringify(failure))
    for (const reason of refused) console.log(JSON.stringify({ file: id, refused: reason }))
    if (performance.now() - start > 30_000) break
  }
}
console.error(`Seed ${seed}, engine ${engine.name}:`, counts)
if (left) console.error(`${left} files were left when the time was over.`)
process.exitCode = counts.failures ? 1 : 0
