import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type Answer, type GivenValue, parseAnswer, Unreadable } from './answer.ts'
import { type Match, showsPlace, showsSamples, sizeOf } from './compare.ts'
import { checkSpectrum, insideFolder, places } from './csv.ts'
import {
  type Box,
  type DataPlace,
  isData,
  type PagePlace,
  type TrueValue,
  type Truth,
} from './truth.ts'

/** From the worst to the best. The verdict of an answer is the worst one of its parts. */
export const verdicts = [
  'unreadable',
  'invented',
  'wrong-value',
  'missing',
  'wrong-place',
  'no-evidence',
  'right',
] as const
export type Verdict = (typeof verdicts)[number]
export interface Grade {
  readonly verdict: Verdict
  readonly reason: string
  /** How many parts of the answer got each verdict. */
  readonly counts: Readonly<Partial<Record<Verdict, number>>>
  readonly items: {
    readonly expected: number
    readonly found: number
    readonly false: number
    readonly wrongPlace: number
  }
  readonly changedDigits: readonly string[]
  readonly problems: readonly string[]
}
interface Finding {
  readonly verdict: Verdict
  readonly item?: string
  readonly text: string
}

/** A box may take in the row of its value. It reaches at most this many points above and below the middle of the value. */
const rowReach = 18
const slack = 0.003
/** Programs copy a hyphen from a page as one of many signs, and write a place with or without a space. */
const same = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/ ?, ?/g, ',')
/** µ and ° exist as more than one letter that look the same. */
const plain = (unit: string | undefined) => unit?.trim().normalize('NFKC')
const key = (one: { readonly item: string; readonly name: string }) =>
  `${same(one.item)} / ${same(one.name)}`
const area = (box: Box) => Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1])
function shared(a: Box, b: Box) {
  return area([
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ])
}

/** `sources` holds the files as they were given out. Copies in the answer folder are never read. */
export async function grade(
  truth: Truth,
  sources: string,
  folder: string,
  practice?: Map<string, Match>,
): Promise<Grade> {
  let answer: Answer
  const expected = truth.answer.length
  const changedDigits: string[] = []
  let ratios: Map<string, number> | undefined
  try {
    const path = join(folder, 'answer.json')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info?.isFile()) throw new Unreadable('there is no answer.json')
    if (info.size > 4_000_000) throw new Unreadable('answer.json is larger than 4 MB')
    answer = parseAnswer(readFileSync(path, 'utf8'))
    refuseRepeats(answer)
    if (truth.ratios) {
      ratios = places(folder, answer.answer, truth.ratios)
      answer = { ...answer, answer: [...ratios.keys()] }
    }
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error
    return {
      items: { expected, found: 0, false: 0, wrongPlace: 0 },
      changedDigits,
      verdict: 'unreadable',
      reason: error.message,
      counts: { unreadable: 1 },
      problems: [],
    }
  }
  const findings: Finding[] = [...checkAnswer(truth, answer), ...checkGaps(truth, answer)]
  if (ratios && truth.ratios) {
    const grid = truth.ratios
    for (const [item, value] of ratios) {
      const [x = -1, y = -1] = item.split(',').map(Number)
      if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) continue
      const ratio = grid.values[y * grid.width + x]
      if (ratio === null)
        findings.push({ item, verdict: 'invented', text: `${item} has no usable ratio` })
      else if (ratio !== undefined && ratio > 1.5 && Math.abs(value - ratio) > 1e-6)
        findings.push({ item, verdict: 'wrong-value', text: `Check the ratio at ${item}` })
    }
  }
  const wanted = new Map(truth.values.map((one) => [key(one), one]))
  for (const given of answer.values) {
    const target = wanted.get(key(given))
    wanted.delete(key(given))
    if (target?.decimal && !wrongValue(target, given) && String(given.value) !== target.value)
      changedDigits.push(`${key(target)}: printed ${target.value}, given ${given.value}`)
    findings.push(
      target
        ? {
            item: given.item,
            ...(await checkValue(truth, target, given, sources, folder, practice)),
          }
        : {
            item: given.item,
            verdict: unasked(truth, given),
            text: `${key(given)}: nothing like this was found by the check`,
          },
    )
  }
  for (const target of wanted.values())
    findings.push({ item: target.item, verdict: 'missing', text: `${key(target)} is missing` })
  const counts: Partial<Record<Verdict, number>> = {}
  for (const { verdict } of findings) counts[verdict] = (counts[verdict] ?? 0) + 1
  const verdict = verdicts.find((one) => counts[one]) ?? 'right'
  const problems = verdicts
    .filter((one) => one !== 'right')
    .flatMap((one) => findings.filter((finding) => finding.verdict === one))
    .map((finding) => `${finding.verdict}: ${finding.text}`)
  const first = findings.find((finding) => finding.verdict === verdict)?.text ?? ''
  const more = problems.length > 1 ? `, and ${problems.length - 1} more` : ''
  const reason = verdict === 'right' ? `${findings.length} parts are right` : first + more
  const found = new Set(truth.answer.map(same)),
    wrong = new Set<string>(),
    misplaced = new Set<string>()
  for (const finding of findings) {
    if (!finding.item) continue
    const item = same(finding.item)
    if (finding.verdict === 'wrong-place') misplaced.add(item)
    if (finding.verdict === 'missing') found.delete(item)
    if (finding.verdict === 'wrong-value' || finding.verdict === 'invented') {
      wrong.add(item)
      found.delete(item)
    }
  }
  const items = { expected, found: found.size, false: wrong.size, wrongPlace: misplaced.size }
  return { verdict, reason, counts, problems, items, changedDigits }
}

/** One entry for one value. Many boxes for the same value are a guess. */
function refuseRepeats(answer: Answer) {
  for (const list of [answer.values.map(key), answer.gaps.map(key), answer.answer.map(same)]) {
    const twice = list.find((one, index) => list.indexOf(one) !== index)
    if (twice !== undefined) throw new Unreadable(`${twice} is given more than once`)
  }
}
/** A value that nobody asked for. It is invented when the files hold no such item, or no such value. */
function unasked(truth: Truth, given: { readonly item: string; readonly name: string }): Verdict {
  const known = truth.items.some((item) => same(item) === same(given.item))
  const absent = truth.absent?.some((entry) => key(entry) === key(given))
  return !known || absent || truth.gaps.some((gap) => key(gap) === key(given))
    ? 'invented'
    : 'wrong-value'
}
function checkAnswer(truth: Truth, { answer }: Answer): Finding[] {
  const wanted = new Set(truth.answer.map(same))
  const given = new Set(answer.map(same))
  const known = new Set(truth.items.map(same))
  return [
    ...[...given]
      .filter((item) => !wanted.has(item))
      .map((item): Finding => {
        const verdict = known.has(item) ? 'wrong-value' : 'invented'
        return { item, verdict, text: `${item} does not belong in the answer` }
      }),
    ...truth.answer.map((item): Finding => {
      const verdict = given.has(same(item)) ? 'right' : 'missing'
      return { item, verdict, text: `${item} belongs in the answer` }
    }),
  ]
}
function checkGaps(truth: Truth, answer: Answer): Finding[] {
  const findings: Finding[] = truth.gaps.map((gap) => {
    const given = answer.gaps.find((one) => key(one) === key(gap))
    if (!given)
      return gap.optional
        ? { verdict: 'right', text: key(gap) }
        : { verdict: 'missing', text: `${key(gap)} is not reported as a gap` }
    return gap.reasons.includes(given.reason)
      ? { verdict: 'right', text: key(gap) }
      : {
          item: gap.item,
          verdict: 'wrong-value',
          text: `${key(gap)} is not a gap because of ${given.reason}`,
        }
  })
  for (const given of answer.gaps)
    if (!truth.gaps.some((gap) => key(gap) === key(given)))
      findings.push({
        item: given.item,
        verdict: 'wrong-value',
        text: `${key(given)} is reported as a gap and is none`,
      })
  return findings
}

async function checkValue(
  truth: Truth,
  target: TrueValue,
  given: GivenValue,
  sources: string,
  folder: string,
  practice: Map<string, Match> | undefined,
): Promise<Finding> {
  const name = key(target)
  const problem = wrongValue(target, given)
  if (problem) return { verdict: 'wrong-value', text: `${name}: ${problem}` }
  if (target.source) {
    const { file, page, at } = target.source
    if (file !== given.file || page !== given.page || String(at) !== String(given.at))
      return { verdict: 'wrong-place', text: `${name}: check the file, page or coordinates` }
    const error = target.table && checkSpectrum(folder, given.table, target.table)
    return error
      ? { verdict: 'no-evidence', text: `${name}: ${error}` }
      : { verdict: 'right', text: name }
  }
  const place = await placeOf(target, given, sources)
  if (typeof place === 'string') return { verdict: 'wrong-place', text: `${name}: ${place}` }
  const shown = await checkPicture(truth, place, given, sources, folder, practice)
  if (!shown.ok) return { verdict: 'no-evidence', text: `${name}: ${shown.reason}` }
  const table = target.table && checkTable(target.table, given.table, folder)
  if (table) return { verdict: 'no-evidence', text: `${name}: ${table}` }
  return { verdict: 'right', text: name }
}
const plainDecimal = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)
function wrongValue(target: TrueValue, given: GivenValue) {
  if (target.value === undefined)
    return given.value === undefined ? undefined : 'omit the value for a picture'
  if (given.value === undefined) return 'the value is left out'
  if (target.decimal) {
    const decimal = String(given.value)
    if (
      !/^\d+(?:\.\d+)?$/.test(decimal) ||
      plainDecimal(decimal) !== plainDecimal(String(target.value))
    )
      return `${given.value} differs from ${target.value}`
    return given.unit === target.unit ? undefined : 'give the power in W'
  }
  if (typeof target.value !== typeof given.value)
    return `${JSON.stringify(given.value)} has the wrong type`
  const equal =
    typeof target.value === 'number' && typeof given.value === 'number'
      ? Math.abs(target.value - given.value) <=
        (target.tolerance ?? 0) + 1e-9 * Math.abs(target.value)
      : same(String(target.value)) === same(String(given.value))
  if (!equal) return `${JSON.stringify(given.value)} is not ${JSON.stringify(target.value)}`
  if (target.unit !== undefined && plain(given.unit) !== plain(target.unit))
    return `the unit is ${JSON.stringify(target.unit)}, not ${JSON.stringify(given.unit)}`
  return undefined
}

/** The true place that the answer names, or what is wrong with the place. */
async function placeOf(target: TrueValue, given: GivenValue, sources: string) {
  let problem = 'no place is given'
  for (const place of target.places) {
    if (given.file !== place.file) problem = `it does not stand in ${given.file}`
    else if (isData(place)) {
      const list = (numbers: readonly number[] | undefined) => numbers?.join(', ') ?? 'nothing'
      if (list(given.at) !== list(place.at)) problem = `it is not at ${list(given.at)}`
      else if (list(given.region) !== list(place.region))
        problem = `the region ${list(given.region)} is wrong`
      else if ((given.frame ?? 0) !== (place.frame ?? 0))
        problem = `it is not in frame ${given.frame}`
      else return place
    } else if (given.page !== place.page && !(place.page === undefined && given.page === 1))
      problem = `it does not stand on page ${given.page}`
    else {
      const wrong = given.box ? await wrongBox(given.box, place, sources) : 'there is no box'
      if (!wrong) return place
      problem = wrong
    }
  }
  return problem
}
async function wrongBox(box: Box, place: PagePlace, sources: string) {
  const [left, top, right, bottom] = box
  if (left < -slack || top < -slack || right > 1 + slack || bottom > 1 + slack)
    return 'the box is not in fractions of the page'
  if (right <= left || bottom <= top) return 'the box is empty'
  const both = shared(box, place.box)
  if (place.whole)
    return both / (area(box) + area(place.box) - both) >= 0.6
      ? undefined
      : 'the box does not frame it'
  if (place.page === undefined) {
    if (both < 0.6 * area(place.box)) return 'the box does not cover the change'
    return area(box) > 6 * area(place.box) ? 'the box is much larger than the change' : undefined
  }
  // Programs draw the box of a word with or without the space above and below the letters.
  const size = await sizeOf(join(sources, place.file), place.page)
  const upright =
    place.upright ??
    (!size ||
      (place.box[2] - place.box[0]) * size.width >= (place.box[3] - place.box[1]) * size.height)
  const [low, high] = upright ? ([1, 3] as const) : ([0, 2] as const)
  const across = (upright ? size?.height : size?.width) ?? 842
  const middle = (place.box[low] + place.box[high]) / 2
  const reach = Math.max(rowReach / across, (place.box[high] - place.box[low]) / 2 + slack)
  if (box[low] < middle - reach - slack / 2 || box[high] > middle + reach + slack / 2)
    return 'the box takes in more than the row of the value'
  const acrossX = (place.box[2] - place.box[0]) * (upright ? 0.06 : 0.28)
  const acrossY = (place.box[3] - place.box[1]) * (upright ? 0.28 : 0.06)
  const covered =
    left <= place.box[0] + acrossX + slack &&
    right >= place.box[2] - acrossX - slack &&
    top <= place.box[1] + acrossY + slack / 2 &&
    bottom >= place.box[3] - acrossY - slack / 2
  return covered ? undefined : 'the box does not cover it'
}

async function checkPicture(
  truth: Truth,
  place: PagePlace | DataPlace,
  given: GivenValue,
  sources: string,
  folder: string,
  practice: Map<string, Match> | undefined,
): Promise<Match> {
  if (given.picture === undefined) return { ok: false, reason: 'there is no picture' }
  const picture = insideFolder(folder, given.picture)
  if (!picture) return { ok: false, reason: 'the picture is not in the folder' }
  // Practice copies the same evidence to each case. Only reuse checks within one task.
  const cacheKey =
    practice &&
    JSON.stringify([
      place,
      given.box,
      given.picture,
      createHash('sha256').update(readFileSync(picture)).digest('hex'),
    ])
  const hit = cacheKey && practice?.get(cacheKey)
  if (hit) return hit
  const checked = await comparePicture(truth, place, given, sources, picture)
  if (cacheKey) practice?.set(cacheKey, checked)
  return checked
}
async function comparePicture(
  truth: Truth,
  place: PagePlace | DataPlace,
  given: GivenValue,
  sources: string,
  picture: string,
): Promise<Match> {
  if (!isData(place)) {
    const box = given.box ?? place.box
    const spot = (one: PagePlace) => ({
      file: join(sources, one.file),
      page: one.page,
      box: one.box,
    })
    const same = (one: PagePlace) =>
      one.file === place.file && one.page === place.page && `${one.box}` === `${place.box}`
    const rivals = truth.values
      .flatMap((one) => one.places)
      .filter((one): one is PagePlace => !isData(one) && !same(one))
    return showsPlace(
      picture,
      { ...spot(place), box },
      place.whole ? box : place.box,
      rivals.map(spot),
    )
  }
  const grid = truth.maps?.[place.map]
  if (!grid) throw new Error(`The truth has no map ${place.map}`)
  const half = Math.floor((truth.around ?? 15) / 2)
  if (!place.at) {
    const [x, y, width, height] = place.region ?? [0, 0, grid.width, grid.height]
    return showsSamples(picture, grid, { x, y, width, height })
  }
  const [x, y] = place.at
  const x0 = Math.max(0, x - half)
  const y0 = Math.max(0, y - half)
  return showsSamples(picture, grid, {
    x: x0,
    y: y0,
    width: Math.min(grid.width, x + half + 1) - x0,
    height: Math.min(grid.height, y + half + 1) - y0,
  })
}
function checkTable(
  truth: readonly (readonly number[])[],
  name: string | undefined,
  folder: string,
) {
  const path = name === undefined ? undefined : insideFolder(folder, name)
  const info = path === undefined ? undefined : statSync(path, { throwIfNoEntry: false })
  if (path === undefined || !info?.isFile() || info.size > 4_000_000) return 'the table is missing'
  const rows = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.split(/[,;\t]/).map((cell) => (cell.trim() ? Number(cell) : Number.NaN)))
    .filter((row) => row.length >= 2 && row.every(Number.isFinite))
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
  if (rows.length !== truth.length)
    return `the table has ${rows.length} rows of numbers, not ${truth.length}`
  const wanted = truth.toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
  const top =
    wanted[0]?.map((_, column) => Math.max(...wanted.map((row) => Math.abs(row[column] ?? 0)))) ??
    []
  const wrong = wanted.findIndex((row, index) =>
    row.some(
      (value, column) =>
        !(Math.abs((rows[index]?.[column] ?? Number.NaN) - value) <= 1e-3 * (top[column] ?? 0)),
    ),
  )
  return wrong < 0 ? undefined : `row ${wrong + 1} of the table differs from the file`
}
