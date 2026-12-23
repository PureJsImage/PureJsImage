import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { locate } from '../../../src/index.ts'
import { load, type Pair, type Plane, pairs, read } from '../pairs.ts'
import { type Inputs, isHeld, pictures, pinned } from './inputs.ts'
import { npy } from './npy.ts'
import { random } from './random.ts'
import type { Answer } from './score.ts'
import type { Result, Task } from './task.ts'

/** Changes that the plan asks 98% of. The others are listed one by one. */
const harder: Readonly<Record<string, string>> = {
  crop25: 'crop of a quarter of each side',
  screen: 'picture on a screenshot',
  shared: 'photo that two pages share',
  perspective: 'perspective',
}
/** Pairs without a position, or with many. */
const patterns: Readonly<Record<string, string>> = {
  plain: 'plain pictures and checkerboards',
  tiles: 'plain pictures and checkerboards',
  strips: 'two neighboring halves of a picture',
}
const rowOf = (name: string) => `locate, ${harder[name] ?? 'other changes'}`

type Found = Awaited<ReturnType<typeof locate>>
type Yes = Extract<Found, { answer: 'yes' }>

const png = ({ data, width, height }: Plane) =>
  load({ data, width, height }).png({ compressionLevel: 1 }).toBuffer()

/** The largest distance of the corners from their true place, as a share of the longer side. */
function error(found: Yes, { part, whole, back, box = [0, 0, part.width, part.height] }: Pair) {
  if (!back) throw new Error('This pair has no true position')
  let most = 0
  for (const x of [box[0], box[2]])
    for (const y of [box[1], box[3]]) {
      const [u, v] = back(x, y)
      const to = found.toWhole(x, y)
      most = Math.max(most, Math.hypot(u - to.x, v - to.y))
    }
  return most / Math.max(whole.width, whole.height)
}

/** One picture in its 22 changed copies, against patterns and against other pictures. */
async function copies(file: string, page: string, others: readonly string[]): Promise<Result> {
  const name = basename(file)
  const held = isHeld(name)
  const hash = createHash('sha256')
  const answers: Answer[] = []
  const planes = await Promise.all(others.map(read))
  const [first] = planes
  if (!first) throw new Error('Every source needs another picture')
  let whole: Plane | undefined
  let picture = Buffer.alloc(0)
  for await (const pair of pairs(file, page, first)) {
    // Both pages have the same header, so either answer is right.
    if (pair.name === 'layout') continue
    const { width, height } = pair.part
    const part = pair.measured ? npy(pair.measured, width, height) : await png(pair.part)
    if (pair.whole !== whole) picture = await png(pair.whole)
    whole = pair.whole
    hash.update(part).update(picture)
    const found = await locate(part, {
      in: picture,
      ...(pair.measured ? { part: { axes: ['axis1', 'axis0'] } } : {}),
    })
    const id = `${name} ${pair.name}`
    if (!pair.back) {
      answers.push(stranger(`locate, ${patterns[pair.name] ?? pair.name}`, id, held, found))
      continue
    }
    const off = found.answer === 'yes' ? error(found, pair) : Number.POSITIVE_INFINITY
    const right = off < 0.01
    const detail =
      found.answer === 'yes' ? `${(100 * off).toFixed(2)}% off` : `${found.answer}: ${found.reason}`
    answers.push({
      row: rowOf(pair.name),
      id,
      held,
      asked: 1,
      right: right ? 1 : 0,
      wrong: found.answer === 'yes' && !right ? 1 : 0,
      ...(right ? {} : { detail }),
    })
  }
  picture = await png(await read(file))
  for (const [i, other] of planes.entries()) {
    const part = await png(other)
    hash.update(part)
    const id = `${basename(others[i] ?? '')} in ${name}`
    const found = await locate(part, { in: picture })
    answers.push(stranger('locate, other pictures', id, held, found))
  }
  return { answers, digest: hash.digest('hex') }
}

/** A pair that must not match. `unclear` is a right answer too. */
function stranger(
  row: string,
  id: string,
  held: boolean,
  found: Found,
  bad = found.answer === 'yes',
) {
  const detail = found.answer === 'yes' ? `yes, ${found.kind}, same ${found.same.toFixed(2)}` : ''
  const count = { asked: 1, right: bad ? 0 : 1, wrong: bad ? 1 : 0 }
  return { row, id, held, ...count, ...(bad ? { detail } : {}) }
}

/**
 * Checkerboards with fields of 12 and of 13 pixels. Any field fits any other one, so there is no
 * position to report.
 */
async function checkerboards(): Promise<Result> {
  const answers: Answer[] = []
  for (const [width, height] of [
    [512, 512],
    [700, 500],
    [960, 540],
    [960, 570],
    [191, 960],
  ] as const) {
    const [part, whole] = await Promise.all(
      [12, 13].map((step) => {
        const field = (_: unknown, i: number) =>
          ((Math.floor((i % width) / step) + Math.floor(i / width / step)) % 2) * 255
        return png({ width, height, data: Uint8Array.from({ length: width * height }, field) })
      }),
    )
    if (!part || !whole) throw new Error('Two checkerboards are needed')
    const found = await locate(part, { in: whole })
    const id = `checkerboard of ${width} by ${height}`
    answers.push(stranger(`locate, ${patterns.tiles}`, id, false, found))
  }
  return { answers, digest: '' }
}

const [photosOfOne, paintingsApart, versions] = [
  'locate, two photos of one painting',
  'locate, different paintings',
  'locate, versions of one motif are no copies',
] as const

/** Two files of the list, such as two photos of one painting. */
async function files(
  { files: folder }: Inputs,
  row: typeof photosOfOne | typeof paintingsApart | typeof versions,
  a: string,
  b: string,
): Promise<Result> {
  const name = (file: string) => basename(file).replace(/\.\w+$/, '')
  const id = `${name(a)} in ${name(b)}`
  const held = isHeld(name(a).split('-')[0] ?? '')
  const found = await locate(join(folder, a), { in: join(folder, b) })
  if (row !== photosOfOne) {
    // Another version of one motif can be a variant or have a region in common.
    const bad = found.answer === 'yes' && (row === paintingsApart || found.kind === 'copy')
    return { answers: [stranger(row, id, held, found, bad)], digest: '' }
  }
  const right = found.answer === 'yes'
  const detail = right ? {} : { detail: `${found.answer}: ${found.reason}` }
  return {
    answers: [{ row, id, held, asked: 1, right: right ? 1 : 0, wrong: 0, ...detail }],
    digest: '',
  }
}

export function locateTasks(inputs: Inputs): Task[] {
  const { photos, screens, web, small, others } = pictures(inputs)
  // `measure.ts` asks all of these. A fifth of them is enough for every week.
  const sources = [...photos, ...screens, ...web, ...small.slice(0, 60)]
  const pages = [...screens, ...web]
  const unrelated = [...small.slice(60), ...others]
  const tasks: Task[] = [{ id: 'locate/checkerboards', cost: 3, run: checkerboards }]
  for (const [i, file] of sources.entries()) {
    if (i % 5 !== 1) continue
    const page = pages.filter((other) => other !== file)[i % (pages.length - 1)] ?? ''
    const strangers = [0, 97, 141, 210].map((k) => unrelated[(i + k) % unrelated.length] ?? '')
    tasks.push({
      id: `locate/${basename(file)}`,
      cost: 14,
      run: () => copies(file, page, strangers),
    })
  }
  const match = pinned.files.map(({ file }) => file).filter((file) => file.startsWith('match/'))
  const paintings = match.filter((file) => file.startsWith('match/g'))
  const group = (file: string) => file.split('-')[0]
  const all = paintings.flatMap((a, i) => paintings.slice(i + 1).map((b) => [a, b] as const))
  const one = all.filter(([a, b]) => group(a) === group(b))
  const apart = random(43)
    .shuffled(all.filter(([a, b]) => group(a) !== group(b)))
    .slice(0, 80)
  const alike = match
    .filter((file) => /look(0\d|1[0135])-a/.test(file))
    .map((a) => [a, a.replace('-a', '-b')] as const)
  for (const [row, list] of [
    [photosOfOne, one],
    [paintingsApart, apart],
    [versions, alike],
  ] as const)
    for (const [a, b] of list)
      tasks.push({
        id: `locate/${basename(a)} ${basename(b)}`,
        cost: 1,
        run: () => files(inputs, row, a, b),
      })
  return tasks
}
