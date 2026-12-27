// Counts how often `compare OLD NEW` says what the script did.
//   node benchmark/changes/score.ts DIR [--part folders|documents|catalogs|unchanged] [--shard i/n] [--show]
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { findChanges } from '../../src/changes/node.ts'
import type {
  FigureChange,
  FolderChanges,
  PictureChange,
  WordChange,
} from '../../src/changes/types.ts'
import { judgeCatalog } from './score-catalogs.ts'
import type { Box, TrueCatalog, TrueDocument, TrueFolder, TruePicture, TrueWords } from './truth.ts'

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
  if (values.show)
    console.log(...words.map((word) => (typeof word === 'string' ? word : JSON.stringify(word))))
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

async function compareFolders(path: string): Promise<FolderChanges> {
  const report = await findChanges(join(path, 'old'), join(path, 'new'))
  if (report.kind !== 'pictures') throw new Error(`${path} holds no folders of pictures`)
  return report
}

async function folders() {
  const names = readdirSync(root).filter((name) => name.startsWith('folder-'))
  for (const name of names.sort().filter((_, i) => i % shards === shard)) {
    const truth: TrueFolder = JSON.parse(readFileSync(join(root, name, 'truth.json'), 'utf8'))
    const report = await compareFolders(join(root, name))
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
  const report = await compareFolders(join(root, 'unchanged'))
  for (const picture of report.pictures) {
    count(`unchanged ${picture.verdict}`)
    if (picture.verdict !== 'same') show(picture)
  }
  count('unchanged not read', report.failed.length)
}

const plain = (text: string | undefined) => (text ?? '').replace(/[\s-]/gu, '')

/** True when an entry of the report is about this change. */
function tells(change: WordChange, truth: TrueWords) {
  const [old, next] = [plain(change.old?.text), plain(change.new?.text)]
  const [from, to] = [plain(truth.old), plain(truth.new)]
  if (truth.kind === 'line-new') return to.slice(0, 60) === next.slice(0, 60)
  if (truth.kind === 'line-gone') return from.slice(0, 60) === old.slice(0, 60)
  if (truth.kind === 'running') return change.kind === 'running' && old === from && next === to
  return !!old && !!next && old.includes(from) && next.includes(to)
}

function figure(name: string, truth: TruePicture, answer: FigureChange | undefined) {
  const [right = 'same'] = truth.verdict
  const got = answer?.verdict ?? 'nothing'
  const outcome = truth.verdict.some((verdict) => verdict === got)
    ? 'right'
    : ['same', 'moved', 'nothing'].includes(got)
      ? 'WRONG SAME'
      : got === 'unclear'
        ? 'unclear'
        : `wrong ${got}`
  count(`figure ${right.padEnd(8)} ${outcome}`)
  if (outcome !== 'right') show(name, truth, answer)
  if (outcome === 'right' && truth.was) {
    const known = !!answer?.was && truth.was.startsWith(answer.was.name)
    count(`figure ${right.padEnd(8)} ${known ? 'right source' : 'without source'}`)
    if (!known) show(name, 'source', truth, answer)
  }
}

async function documents() {
  const names = readdirSync(root).filter((name) => name.startsWith('document-'))
  for (const name of names.sort().filter((_, i) => i % shards === shard)) {
    const truth: TrueDocument = JSON.parse(readFileSync(join(root, name, 'truth.json'), 'utf8'))
    const report = await findChanges(join(root, name, 'old.pdf'), join(root, name, 'new.pdf'))
    if (report.kind !== 'documents') continue
    show(name, report.summary, ...report.notes)
    count('pages', report.pages.new)
    const used = new Set<WordChange>()
    for (const words of truth.words) {
      const change = report.words.find((change) => !used.has(change) && tells(change, words))
      count(`words ${words.kind.padEnd(9)} ${change ? 'found' : 'MISSED'}`)
      if (change) used.add(change)
      else show(name, 'missed', words)
    }
    for (const change of report.words)
      if (!used.has(change)) {
        count(`words extra ${change.kind}`)
        show(name, 'extra', change)
      }
    const known = new Set<FigureChange>()
    for (const { caption, verdict, was, made } of truth.figures) {
      const answer = report.figures.find((f) => caption.startsWith(f.name) || f.name === caption)
      if (answer) known.add(answer)
      figure(name, { verdict, made, new: caption, ...(was ? { was } : {}) }, answer)
    }
    for (const f of report.figures) {
      if (known.has(f)) continue
      const fine = f.verdict === 'same' || f.verdict === 'moved'
      count(
        `figure unchanged ${fine ? 'right' : f.verdict === 'unclear' ? 'unclear' : `WRONG ${f.verdict}`}`,
      )
      if (!fine) show(name, 'false alarm', f)
    }
    for (const failure of report.failed) show(name, failure)
  }
}

async function catalogs() {
  const names = readdirSync(root).filter((name) => name.startsWith('catalog-'))
  for (const name of names.sort().filter((_, i) => i % shards === shard)) {
    const truth: TrueCatalog = JSON.parse(readFileSync(join(root, name, 'truth.json'), 'utf8'))
    const report = await findChanges(join(root, name, 'old.pdf'), join(root, name, 'new.pdf'))
    if (report.kind !== 'documents') continue
    show(name, truth.by, truth.made, report.summary, report.notes, report.failed)
    count('catalogs')
    judgeCatalog(truth, report, count, (...words) => show(name, ...words))
  }
}

const start = performance.now()
if (values.part === 'folders') await folders()
if (values.part === 'documents') await documents()
if (values.part === 'catalogs') await catalogs()
if (values.part === 'unchanged') await unchanged()
for (const [name, n] of [...counts].sort()) console.log(String(n).padStart(5), name)
console.log(((performance.now() - start) / 1000).toFixed(1), 's')
