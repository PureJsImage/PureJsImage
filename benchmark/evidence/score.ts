import { lstatSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { type Answer, type GivenValue, parseAnswer, Unreadable } from './answer.ts'
import { type Match, showsPlace, showsSamples, sizeOf } from './compare.ts'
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
  readonly problems: readonly string[]
}
interface Finding {
  readonly verdict: Verdict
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
export async function grade(truth: Truth, sources: string, folder: string): Promise<Grade> {
  let answer: Answer
  try {
    const path = join(folder, 'answer.json')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info?.isFile()) throw new Unreadable('there is no answer.json')
    if (info.size > 4_000_000) throw new Unreadable('answer.json is larger than 4 MB')
    answer = parseAnswer(readFileSync(path, 'utf8'))
    refuseRepeats(answer)
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error
    return { verdict: 'unreadable', reason: error.message, counts: { unreadable: 1 }, problems: [] }
  }
  const findings: Finding[] = [...checkAnswer(truth, answer), ...checkGaps(truth, answer)]
  for (const given of answer.values) {
    const target = truth.values.find((one) => key(one) === key(given))
    findings.push(
      target
        ? await checkValue(truth, target, given, sources, folder)
        : {
            verdict: unasked(truth, given),
            text: `${key(given)}: nothing like this was found by the check`,
          },
    )
  }
  for (const target of truth.values)
    if (!answer.values.some((given) => key(given) === key(target)))
      findings.push({ verdict: 'missing', text: `${key(target)} is missing` })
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
  return { verdict, reason, counts, problems }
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
  return !known || truth.gaps.some((gap) => key(gap) === key(given)) ? 'invented' : 'wrong-value'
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
        return { verdict, text: `${item} does not belong in the answer` }
      }),
    ...truth.answer.map((item): Finding => {
      const verdict = given.has(same(item)) ? 'right' : 'missing'
      return { verdict, text: `${item} belongs in the answer` }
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
      : { verdict: 'wrong-value', text: `${key(gap)} is not a gap because of ${given.reason}` }
  })
  for (const given of answer.gaps)
    if (!truth.gaps.some((gap) => key(gap) === key(given)))
      findings.push({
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
): Promise<Finding> {
  const name = key(target)
  const problem = wrongValue(target, given)
  if (problem) return { verdict: 'wrong-value', text: `${name}: ${problem}` }
  const place = await placeOf(target, given, sources)
  if (typeof place === 'string') return { verdict: 'wrong-place', text: `${name}: ${place}` }
  const shown = await checkPicture(truth, place, given, sources, folder)
  if (!shown.ok) return { verdict: 'no-evidence', text: `${name}: ${shown.reason}` }
  const table = target.table && checkTable(target.table, given.table, folder)
  if (table) return { verdict: 'no-evidence', text: `${name}: ${table}` }
  return { verdict: 'right', text: name }
}
function wrongValue(target: TrueValue, given: GivenValue) {
  if (target.value === undefined) return undefined
  if (given.value === undefined) return 'the value is left out'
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
    !size ||
    (place.box[2] - place.box[0]) * size.width >= (place.box[3] - place.box[1]) * size.height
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

function insideFolder(folder: string, name: string) {
  const path = normalize(name)
  if (isAbsolute(path) || path.startsWith('..')) return undefined
  // A link could lead to a picture that the answer does not bring.
  let at = folder
  for (const part of path.split('/')) {
    at = join(at, part)
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined
  }
  return at
}
async function checkPicture(
  truth: Truth,
  place: PagePlace | DataPlace,
  given: GivenValue,
  sources: string,
  folder: string,
): Promise<Match> {
  if (given.picture === undefined) return { ok: false, reason: 'there is no picture' }
  const picture = insideFolder(folder, given.picture)
  if (!picture) return { ok: false, reason: 'the picture is not in the folder' }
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
