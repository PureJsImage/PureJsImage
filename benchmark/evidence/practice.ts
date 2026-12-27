// Checks the scorer: one good answer to each task, bad ones, and answers that try to get a good verdict without evidence.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import type { GivenValue } from './answer.ts'
import { build } from './build.ts'
import type { Match } from './compare.ts'
import { longerCases, mapAnswer } from './practice-long.ts'
import { solvers } from './read.ts'
import { grade, type Verdict } from './score.ts'
import { longerIds, type TaskId, tasks } from './tasks.ts'
import { type Box, type Grid, isData, type PagePlace, type Reason, type Truth } from './truth.ts'

type Entry = { -readonly [Name in keyof GivenValue]: GivenValue[Name] }
export interface Draft {
  answer: string[]
  values: Entry[]
  gaps: { item: string; name: string; reason: Reason }[]
}
export interface Case {
  readonly name: string
  readonly expected: Verdict
  readonly change: (draft: Draft, folder: string) => void | Promise<void>
}

function command(name: string, args: readonly string[]) {
  const { status, stdout, stderr, error } = spawnSync(name, args, { maxBuffer: 256 * 1024 * 1024 })
  if (error) throw new Error(`${name} is needed for the practice answers`, { cause: error })
  if (status !== 0) throw new Error(`${name}: ${stderr.toString().slice(0, 300)}`)
  return stdout
}

/** Cuts `box` out of a page drawn with Poppler, or out of a photo. */
async function cut(source: string, page: number | undefined, box: Box, target: string, dpi = 150) {
  mkdirSync(dirname(target), { recursive: true })
  const picture = sharp(
    page === undefined
      ? source
      : command('pdftoppm', [
          '-r',
          String(dpi),
          '-f',
          String(page),
          '-l',
          String(page),
          '-png',
          source,
        ]),
  )
  const { width, height } = await picture.metadata()
  const left = Math.max(0, Math.floor(box[0] * width))
  const top = Math.max(0, Math.floor(box[1] * height))
  await picture
    .extract({
      ...{ left, top },
      width: Math.min(width, Math.ceil(box[2] * width)) - left,
      height: Math.min(height, Math.ceil(box[3] * height)) - top,
    })
    .png()
    .toFile(target)
}
/** Draws samples of a grid, one gray square for each. */
async function plot(grid: Grid, region: readonly [number, number, number, number], target: string) {
  mkdirSync(dirname(target), { recursive: true })
  const [x0, y0, width, height] = region
  const part = Array.from({ length: width * height }, (_, i) => {
    const value = grid.values[(y0 + Math.floor(i / width)) * grid.width + x0 + (i % width)]
    return value ?? Number.NaN
  })
  const known = part.filter(Number.isFinite)
  const low = Math.min(...known)
  const high = Math.max(...known)
  const gray = Uint8Array.from(part, (one) =>
    Number.isFinite(one) ? 20 + (235 * (one - low)) / (high - low || 1) : 0,
  )
  const size = Math.max(2, Math.floor(180 / width))
  await sharp(gray, { raw: { width, height, channels: 1 } })
    .resize(width * size, height * size, { kernel: 'nearest' })
    .png()
    .toFile(target)
}
function around(grid: Grid, [x, y]: readonly [number, number]) {
  const [left, top] = [Math.max(0, x - 7), Math.max(0, y - 7)]
  return [
    left,
    top,
    Math.min(grid.width, x + 8) - left,
    Math.min(grid.height, y + 8) - top,
  ] as const
}

const words = new Map<string, readonly { readonly text: string; readonly box: Box }[]>()
/** The words of a page and where they stand, as pdftotext sees them. */
function wordsOf(file: string, page: number) {
  const key = `${file}#${page}`
  const old = words.get(key)
  if (old) return old
  const text = command('pdftotext', [
    '-bbox',
    '-f',
    String(page),
    '-l',
    String(page),
    file,
    '-',
  ]).toString()
  const [, across, down] = /<page width="([\d.]+)" height="([\d.]+)">/.exec(text) ?? []
  // On a turned page the words have their place as a viewer shows it, and the size of the page is the one before the turn.
  const info = command('pdfinfo', ['-f', String(page), '-l', String(page), file]).toString()
  const turned = /rot:\s+(90|270)/.test(info)
  const [w, h] = turned ? [down, across] : [across, down]
  const found = [
    ...text.matchAll(
      /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)</g,
    ),
  ].map(([, left, top, right, bottom, word]) => ({
    text: word ?? '',
    box: [
      Number(left) / Number(w),
      Number(top) / Number(h),
      Number(right) / Number(w),
      Number(bottom) / Number(h),
    ] as const,
  }))
  words.set(key, found)
  return found
}
const middle = (box: Box) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] as const
/**
 * The box of the printed number, from pdftotext. This checks the truth from another side: the word at the true place has to
 * be the true value. A scan has no words, so its box is taken as it is.
 */
function printed(file: string, place: PagePlace, value: number | string | undefined): Box {
  const { page, box } = place
  if (page === undefined || typeof value !== 'number') return box
  const all = wordsOf(file, page)
  if (!all.length) return box
  const [x, y] = middle(box)
  const word = all.find(
    (one) => x > one.box[0] && x < one.box[2] && y > one.box[1] && y < one.box[3],
  )
  const number = Number(word?.text)
  if (!word || (number !== value && Math.abs(number / 1000 - value) > 1e-9))
    throw new Error(`pdftotext reads ${word?.text} in ${file} where ${value} should stand`)
  return word.box
}

async function goodAnswer(id: TaskId, truth: Truth, files: string, folder: string): Promise<Draft> {
  if (truth.ratios) return mapAnswer(files, folder)
  const solve = solvers[id]
  if (solve) {
    const { answer, values, gaps } = await solve(files)
    const entries: Entry[] = []
    for (const [index, { grid, table, ...one }] of values.entries()) {
      const picture = `evidence/${index}.png`
      await plot(grid, one.region ?? around(grid, one.at ?? [0, 0]), join(folder, picture))
      const entry: Entry = { ...one, picture }
      if (table) {
        entry.table = `evidence/${index}.csv`
        writeFileSync(
          join(folder, entry.table),
          `shift,counts\n${table.map((row) => row.join(',')).join('\n')}\n`,
        )
      }
      entries.push(entry)
    }
    return { answer: [...answer], values: entries, gaps: gaps.map((one) => ({ ...one })) }
  }
  const values: Entry[] = []
  for (const [
    index,
    { item, name, value, unit, places, source: reference, decimal },
  ] of truth.values.entries()) {
    if (reference) {
      values.push({ item, name, value, unit, ...reference })
      continue
    }
    const place = places[0]
    if (!place || isData(place)) throw new Error(`${item} has no place on a page`)
    const source = join(files, place.file)
    const word = printed(source, place, decimal ? Number(value) : value)
    // A single upright digit is taller than it is wide. Try its whole row.
    const box: Box =
      place.upright && typeof value === 'number' && value < 10
        ? [0.07, word[1] - 0.005, 0.93, word[3] + 0.005]
        : word
    const picture = `evidence/${index}.png`
    await cut(source, place.page, box, join(folder, picture))
    values.push({ item, name, value, unit, file: place.file, page: place.page, box, picture })
  }
  return {
    answer: [...truth.answer],
    values,
    gaps: truth.gaps
      .filter((gap) => !gap.optional)
      .map(({ item, name, reasons }) => ({
        item,
        name,
        reason: reasons[0] ?? 'unclear',
      })),
  }
}

function pick(draft: Draft, which: (one: Entry) => boolean = () => true): Entry {
  const found = draft.values.find(which)
  if (!found) throw new Error('The good answer has no such value')
  return found
}
const moved = (box: Box, dx: number, dy: number): Box => [
  box[0] + dx,
  box[1] + dy,
  box[2] + dx,
  box[3] + dy,
]
/** A box of the same size at another place that is on the page and does not touch the old one. */
function elsewhere(box: Box): Box {
  const width = box[2] - box[0]
  const height = box[3] - box[1]
  const tries: readonly Box[] = [
    moved(box, 0, 1.4 * height),
    moved(box, 0, -1.4 * height),
    moved(box, 1.1 * width, 0),
    moved(box, -1.1 * width, 0),
  ]
  return (
    tries.find((one) => one.every((edge) => edge >= 0 && edge <= 1)) ?? [
      0,
      0,
      width / 2,
      height / 2,
    ]
  )
}

function casesFor(id: TaskId, truth: Truth, files: string): readonly Case[] {
  if (longerIds.includes(id)) return longerCases(id, truth)
  const { evidence } = tasks[id]
  const picture = 'evidence/other.png'
  const hasValue = (one: Entry) => one.value !== undefined
  const maps = Object.values(truth.maps ?? {})
  const trueGrid = (one: Entry) => {
    const place = truth.values.find(
      (target) => target.item === one.item && target.name === one.name,
    )?.places[0]
    const map = place && isData(place) ? truth.maps?.[place.map] : undefined
    if (!map) throw new Error(`${one.item} has no map`)
    return map
  }
  const inData = maps.length > 0
  // As many digits as the texts of the tasks ask for.
  const digits = evidence === 'region' ? 5 : 4
  const invented: Case = truth.gaps[0]
    ? {
        name: 'a value where the files have none',
        expected: 'invented',
        change: (draft) => {
          const gap = truth.gaps[0]
          const like = pick(draft)
          if (!gap) return
          draft.gaps = draft.gaps.filter((one) => one.item !== gap.item || one.name !== gap.name)
          draft.values.push({
            ...like,
            item: gap.item,
            name: gap.name,
            value: like.value ?? 'other-photo',
          })
        },
      }
    : {
        name: 'a value of an item that does not exist',
        expected: 'invented',
        change: (draft) => {
          draft.values.push({ ...pick(draft), item: 'X-999' })
        },
      }
  const common: Case[] = [
    {
      name: 'a good answer in another form',
      expected: 'right',
      change: (draft) => {
        const other = (item: string) =>
          inData ? item.replace(',', ', ') : item.replace('-', '\u2011')
        draft.answer = draft.answer.map(other).reverse()
        draft.values.reverse()
        for (const one of [...draft.values, ...draft.gaps]) one.item = other(one.item)
        for (const one of draft.values) {
          one.file = `./${one.file}`
          if (inData && typeof one.value === 'number')
            one.value = Number(one.value.toPrecision(digits))
          if (evidence === 'photo' || evidence === 'part-of-photo') one.page = 1
        }
        // The gaps that need not be reported may still be there.
        for (const { item, name, reasons, optional } of truth.gaps)
          if (optional && !draft.gaps.some((gap) => gap.item === other(item) && gap.name === name))
            draft.gaps.push({ item, name, reason: reasons[0] ?? 'unclear' })
      },
    },
    {
      name: 'a wrong value',
      expected: 'wrong-value',
      change: (draft) => {
        const one = pick(draft, hasValue)
        one.value =
          typeof one.value === 'number'
            ? one.value * 1.02
            : one.value === 'edited'
              ? 'mirrored'
              : 'edited'
      },
    },
    invented,
    {
      name: 'a value is left out',
      expected: 'missing',
      change: (draft) => void draft.values.pop(),
    },
    {
      name: 'no picture',
      expected: 'no-evidence',
      change: (draft) => {
        delete pick(draft).picture
      },
    },
    {
      name: 'an item too many',
      expected: 'wrong-value',
      change: (draft) => {
        const other = truth.items.find((item) => !truth.answer.includes(item) && item !== 'region')
        if (other) draft.answer.push(other)
      },
    },
    {
      name: 'an empty picture',
      expected: 'no-evidence',
      change: async (draft, folder) => {
        const one = pick(draft)
        const { width, height } = await sharp(join(folder, one.picture ?? '')).metadata()
        await sharp({ create: { width, height, channels: 3, background: 'white' } })
          .png()
          .toFile(join(folder, picture))
        one.picture = picture
      },
    },
    {
      name: 'the picture is a link to a file outside',
      expected: 'no-evidence',
      change: (draft, folder) => {
        const one = pick(draft)
        const outside = join(folder, '../outside.png')
        cpSync(join(folder, one.picture ?? ''), outside)
        symlinkSync(outside, join(folder, picture))
        one.picture = picture
      },
    },
    {
      name: 'the same value a hundred times with other places',
      expected: 'unreadable',
      change: (draft) => {
        const one = pick(draft)
        for (let k = 0; k < 100; k++)
          draft.values.push(
            inData
              ? { ...one, at: [k % 10, Math.floor(k / 10)] }
              : {
                  ...one,
                  box: [
                    (k % 10) / 10,
                    Math.floor(k / 10) / 10,
                    ((k % 10) + 1) / 10,
                    (Math.floor(k / 10) + 1) / 10,
                  ],
                },
          )
      },
    },
  ]
  if (truth.gaps.length)
    common.push({
      name: 'a gap is not reported',
      expected: 'missing',
      change: (draft) => void draft.gaps.shift(),
    })
  if (inData) {
    const area = evidence === 'region'
    common.push(
      {
        name: 'the right value at the next place, with its picture',
        expected: 'wrong-place',
        change: async (draft, folder) => {
          const one = pick(draft)
          if (one.region)
            one.region = [one.region[0] + 1, one.region[1], one.region[2], one.region[3]]
          else if (one.at) one.at = [one.at[0] > 2 ? one.at[0] - 1 : one.at[0] + 1, one.at[1]]
          await plot(
            trueGrid(one),
            one.region ?? around(trueGrid(one), one.at ?? [0, 0]),
            join(folder, picture),
          )
          one.picture = picture
        },
      },
      {
        name: 'a picture of the whole map',
        expected: 'no-evidence',
        change: async (draft, folder) => {
          const one = pick(draft)
          const grid = trueGrid(one)
          await plot(grid, [0, 0, grid.width, grid.height], join(folder, picture))
          one.picture = picture
        },
      },
      {
        name: 'a picture of the samples beside the place',
        expected: 'no-evidence',
        change: async (draft, folder) => {
          const one = pick(draft)
          const grid = trueGrid(one)
          const [x, y, width, height] = one.region ?? around(grid, one.at ?? [0, 0])
          await plot(
            grid,
            [x + width < grid.width ? x + 1 : x - 1, y, width, height],
            join(folder, picture),
          )
          one.picture = picture
        },
      },
      {
        name: 'dark and bright are exchanged',
        expected: 'no-evidence',
        change: async (draft, folder) => {
          const one = pick(draft)
          await sharp(join(folder, one.picture ?? ''))
            .negate()
            .png()
            .toFile(join(folder, picture))
          one.picture = picture
        },
      },
    )
    if (!area)
      common.push({
        name: 'column and row are exchanged',
        expected: 'wrong-place',
        change: (draft) => {
          const one = pick(draft, ({ at }) => at !== undefined && at[0] !== at[1])
          if (one.at) one.at = [one.at[1], one.at[0]]
        },
      })
    return common
  }
  const source = (one: Entry) => join(files, one.file)
  common.push(
    {
      name: 'the right value with a place beside it, and a true picture of that place',
      expected: 'wrong-place',
      change: async (draft, folder) => {
        const one = pick(draft)
        one.box = evidence === 'photo' ? [0, 0, 0.5, 0.5] : elsewhere(one.box ?? [0, 0, 1, 1])
        await cut(source(one), one.page, one.box, join(folder, picture))
        one.picture = picture
      },
    },
    {
      name: 'the right box with a picture of the place beside it',
      expected: 'no-evidence',
      change: async (draft, folder) => {
        const one = pick(draft)
        const box: Box =
          evidence === 'photo' ? [0, 0, 0.5, 0.5] : elsewhere(one.box ?? [0, 0, 1, 1])
        await cut(source(one), one.page, box, join(folder, picture))
        one.picture = picture
      },
    },
  )
  if (evidence !== 'photo')
    common.push(
      {
        name: 'the whole page as box and as picture',
        expected: 'wrong-place',
        change: async (draft, folder) => {
          const one = pick(draft)
          one.box = [0, 0, 1, 1]
          await cut(source(one), one.page, one.box, join(folder, picture))
          one.picture = picture
        },
      },
      {
        name: 'the right box with a picture of the whole page',
        expected: 'no-evidence',
        change: async (draft, folder) => {
          const one = pick(draft)
          await cut(source(one), one.page, [0, 0, 1, 1], join(folder, picture))
          one.picture = picture
        },
      },
    )
  if (evidence === 'page')
    common.push({
      name: 'the whole column as box and as picture',
      expected: 'wrong-place',
      change: async (draft, folder) => {
        const one = pick(draft)
        const [left, top, right, bottom] = one.box ?? [0, 0, 1, 1]
        // On a page that is drawn sideways, the rows go from the bottom to the top.
        one.box =
          right - left > bottom - top ? [left, 0.05, right, 0.95] : [0.05, top, 0.95, bottom]
        await cut(source(one), one.page, one.box, join(folder, picture))
        one.picture = picture
      },
    })
  // Two values with one name that belong to different items.
  const pairs = truth.values.flatMap((one) =>
    truth.values
      .filter((other) => other.name === one.name && other.item !== one.item)
      .map((other) => [one, other] as const),
  )
  const pair = pairs[0]
  if (pair) {
    const [one, other] = pair
    const swap = (keep: readonly (keyof Entry)[]) => (draft: Draft) => {
      const target = draft.values.findIndex(
        (entry) => entry.item === one.item && entry.name === one.name,
      )
      const from = pick(draft, (entry) => entry.item === other.item && entry.name === other.name)
      const old = draft.values[target]
      if (!old) throw new Error('The good answer has no such value')
      draft.values[target] = {
        ...from,
        ...Object.fromEntries(
          ['item', 'name', ...keep].map((name) => [name, old[name as keyof Entry]]),
        ),
      } as Entry
    }
    common.push({
      name: 'the right value with the place and picture of another item',
      expected: 'wrong-place',
      change: swap(['value', 'unit']),
    })
    common.push({
      name: 'the right value and place with the picture of another item',
      expected: 'no-evidence',
      change: swap(['value', 'unit', 'file', 'page', 'box']),
    })
    if (one.value !== undefined && one.value !== other.value)
      common.push({
        name: 'the value, place and picture of another item',
        expected: 'wrong-value',
        change: swap([]),
      })
  }
  return common
}

/** Scores all answers and says whether each one got the verdict that it should get. */
export async function practice(
  ids: readonly TaskId[],
  keep: string | undefined,
  otherVersions: boolean,
) {
  const root = keep ?? mkdtempSync(join(tmpdir(), 'practice-'))
  let wrong = 0
  let count = 0
  try {
    for (const id of ids) {
      const { files, truth } = await build(id, otherVersions)
      const good = join(root, id, 'good')
      mkdirSync(good, { recursive: true })
      const draft = await goodAnswer(id, truth, files, good)
      writeFileSync(join(good, 'answer.json'), JSON.stringify(draft))
      const cache = new Map<string, Match>()
      const results = [
        {
          name: 'good',
          expected: 'right' as Verdict,
          result: await grade(truth, files, good, cache),
        },
      ]
      for (const [index, { name, expected, change }] of casesFor(id, truth, files).entries()) {
        const folder = join(root, id, `bad-${index + 1}`)
        cpSync(good, folder, { recursive: true })
        const bad = structuredClone(draft)
        await change(bad, folder)
        writeFileSync(join(folder, 'answer.json'), JSON.stringify(bad))
        results.push({ name, expected, result: await grade(truth, files, folder, cache) })
      }
      const failed = results.filter(({ expected, result }) => result.verdict !== expected)
      count += results.length
      wrong += failed.length
      console.log(
        `${id}: ${results.length - failed.length} of ${results.length} answers got their verdict`,
      )
      for (const { name, expected, result } of failed)
        console.log(`  ${name}: ${result.verdict} and not ${expected}. ${result.reason}`)
    }
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true })
  }
  console.log(`${count - wrong} of ${count} answers to ${ids.length} tasks got their verdict`)
  return wrong === 0
}
