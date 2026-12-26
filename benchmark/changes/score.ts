// Counts how often `compare OLD NEW` says what the script did.
//   node benchmark/changes/score.ts DIR [--part folders|documents|unchanged] [--shard i/n] [--show]
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { compareFolders } from '../../src/changes/node.ts'
import type { PictureChange } from '../../src/changes/types.ts'
import type { Box, TrueFolder, TruePicture } from './truth.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    part: { type: 'string', default: 'folders' },
    shard: { type: 'string', default: '0/1' },
    show: { type: 'boolean', default: false },
  },
})
const [dir = ''] = positionals
const [shard = 0, shards = 1] = values.shard.split('/').map(Number)
const root = resolve(dir)
const counts = new Map<string, number>()
const count = (name: string, by = 1) => counts.set(name, (counts.get(name) ?? 0) + by)
const show = (...words: unknown[]) => {
  if (values.show) console.log(...words)
}

const meets = (a: Box, b: Box) =>
  a[0] < b[0] + b[2] + 4 &&
  b[0] < a[0] + a[2] + 4 &&
  a[1] < b[1] + b[3] + 4 &&
  b[1] < a[1] + a[3] + 4

function judge(name: string, truth: TruePicture, answer: PictureChange | undefined) {
  const [right = 'same'] = truth.verdict
  const got = answer?.verdict ?? 'failed'
  // The first four are the worst mistakes.
  const outcome = truth.verdict.includes(got)
    ? 'right'
    : got === 'same'
      ? 'WRONG SAME'
      : got === 'edited'
        ? 'WRONG EDITED'
        : got === 'unclear'
          ? 'unclear'
          : `wrong ${got}`
  count(`${right.padEnd(9)} ${outcome}`)
  if (outcome !== 'right') show(name, truth, answer)
  if (outcome === 'right' && truth.was) {
    const known = answer?.was === truth.was
    count(`${right.padEnd(9)} ${known ? 'right source' : 'without source'}`)
    if (!known) show(name, 'source', truth, answer)
  }
  if (right === 'edited' && got === 'edited' && truth.box) {
    const { box } = truth
    const hits = (answer?.changes ?? []).filter(
      (change) => meets(change.new, box.new) && meets(change.old, box.old),
    ).length
    const extra = (answer?.changes?.length ?? 0) - hits
    count(`edited    ${hits ? 'place found' : 'PLACE MISSED'}`)
    if (extra) count('edited    places too many', extra)
    if (!hits || extra) show(name, 'places', truth, answer?.changes)
  }
}

async function folders() {
  const names = readdirSync(root).filter((name) => name.startsWith('folder-'))
  for (const name of names.sort().filter((_, i) => i % shards === shard)) {
    const truth: TrueFolder = JSON.parse(readFileSync(join(root, name, 'truth.json'), 'utf8'))
    const report = await compareFolders(join(root, name, 'old'), join(root, name, 'new'))
    show(name, report.summary, ...report.notes)
    for (const picture of truth.pictures) {
      const answer = report.pictures.find((p) =>
        picture.new ? p.new === picture.new : p.old === picture.old && !p.new,
      )
      judge(name, picture, answer)
    }
    const known = new Set(truth.pictures.map((p) => p.new ?? p.old))
    for (const p of report.pictures) if (!known.has(p.new ?? p.old)) show(name, 'extra entry', p)
  }
}

async function unchanged() {
  const report = await compareFolders(join(root, 'unchanged/old'), join(root, 'unchanged/new'))
  for (const picture of report.pictures) {
    count(`unchanged ${picture.verdict}`)
    if (picture.verdict !== 'same') show(picture)
  }
  count('unchanged not read', report.failed.length)
}

const start = performance.now()
if (values.part === 'folders') await folders()
if (values.part === 'unchanged') await unchanged()
for (const [name, n] of [...counts].sort()) console.log(String(n).padStart(5), name)
console.log(((performance.now() - start) / 1000).toFixed(1), 's')
