// How often a citation names the right row and heading, and what its picture costs.
//
//   node benchmark/cite/run.ts [--files DIR]... [--part report|tune] [--values N] [--show]
//
// Tables are printed with Chrome. Seeds 1 to 180 and the pages with the part "tune" were used while
// the code was written, seeds 181 to 240 and the other pages only for the report. DIR holds public files of places.json.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { type Citation, type CiteAnswer, type CiteOptions, cite } from '../../src/cite/node.ts'
import { ImageError } from '../../src/errors.ts'
import { type Known, random, tableFile, turnedPages } from './tables.ts'

interface Truth {
  readonly row: readonly string[]
  readonly headings: readonly string[]
}

interface PublicPlace {
  readonly find: string
  readonly near?: string
  /** The words are in a sentence, a chart or a page header, so no row and no heading is right. */
  readonly text?: true
  readonly row?: readonly string[]
  readonly headings?: readonly string[]
}

interface PublicPage {
  readonly part: 'tune' | 'report'
  readonly file: string
  readonly sha256: string
  readonly source: string
  readonly page: number
  readonly places: readonly PublicPlace[]
}

const { values: flags } = parseArgs({
  options: {
    files: { type: 'string', multiple: true, default: [] },
    part: { type: 'string', default: 'report' },
    values: { type: 'string', default: '3' },
    show: { type: 'boolean', default: false },
  },
})

/** Notes that tell a reader to look at the row or the heading again. */
const doubt = /heading|this row|cell of this row|name can be missing|a name holds/i

const budgets = [150, 400] as const

const same = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[‐-―−]/g, '-')
    // Dots lead from a name to its number.
    .replace(/[.\s]{4,}|\s/g, '')

const wordsOf = (citation: Citation, role: string) =>
  same(citation.regions.map((one) => (one.role === role ? (one.text ?? '') : '')).join(''))

class Score {
  readonly tokens: number[] = []
  readonly whole: number[] = []
  count = 0
  exact = 0
  more = 0
  flagged = 0
  wrong = 0
  missing = 0
  overBudget = 0
  readonly title: string

  constructor(title: string) {
    this.title = title
  }

  add(where: string, answer: CiteAnswer, truth: Truth): void {
    this.count++
    const [citation] = answer.citations
    if (!citation || !answer.picture) {
      this.missing++
      if (flags.show) console.log(`${where}: ${answer.reason}`)
      return
    }
    this.tokens.push(answer.picture.tokens)
    this.whole.push(answer.overviewTokens)
    const row = same(truth.row.join(''))
    const headings = same(truth.headings.join(''))
    const label = wordsOf(citation, 'label')
    const heading = wordsOf(citation, 'heading')
    const isExact =
      (label === row || wordsOf(citation, 'context') + label === row) &&
      (heading === headings || wordsOf(citation, 'title') + heading === headings)
    // Every word of the truth is there, with others beside it.
    const isMore =
      truth.row.every((part) => label.includes(same(part))) &&
      truth.headings.every((part) => heading.includes(same(part))) &&
      (row !== '' || label === '') &&
      (headings !== '' || heading === '')
    if (isExact) this.exact++
    else if (isMore) this.more++
    else if (answer.found !== 'yes' || citation.notes.some((note) => doubt.test(note)))
      this.flagged++
    else this.wrong++
    if (flags.show && !isExact)
      console.log(
        `${where}: ${isMore ? 'more words' : 'not right'}, row "${label}" for "${row}", heading "${heading}" for "${headings}", ${answer.found}: ${citation.notes.filter((note) => doubt.test(note)).join(' ')}`,
      )
  }

  print(): void {
    const middle = (list: number[]) =>
      list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
    const share = (count: number) => `${((100 * count) / Math.max(1, this.count)).toFixed(1)}%`
    const { count, exact, more, flagged, wrong, missing, overBudget } = this
    console.log(
      `${this.title}: ${count} values, right ${exact} (${share(exact)}), right with more words ${more}, not right but with a note ${flagged}, wrong without a note ${wrong}, not found or refused ${missing}`,
    )
    console.log(
      `  tokens: ${middle(this.tokens)} for the picture, ${middle(this.whole)} for the whole page (medians), over the budget: ${overBudget}`,
    )
  }
}

/** Cite once without a budget and then with small ones, which must hold. */
async function measure(
  score: Score,
  where: string,
  input: Uint8Array,
  options: CiteOptions,
  truth: Truth,
): Promise<void> {
  try {
    score.add(where, await cite(input, options), truth)
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    score.count++
    score.missing++
    if (flags.show) console.log(`${where}: ${error.message}`)
    return
  }
  for (const maxTokens of budgets) {
    const { picture } = await cite(input, { ...options, maxTokens })
    if (picture && picture.tokens > maxTokens) score.overBudget++
  }
}

async function generated(from: number, to: number): Promise<void> {
  const score = new Score(`Generated tables, seeds ${from} to ${to}`)
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    for (let seed = from; seed <= to; seed++) {
      const file = tableFile(seed)
      await page.setContent(file.html)
      const printed = await page.pdf({ preferCSSPageSize: true, printBackground: true })
      const bytes = file.rotate ? turnedPages(printed, file.rotate) : printed
      const next = random(seed)
      const left: Known[] = [...file.known]
      for (let i = 0; i < Number(flags.values) && left.length; i++) {
        const [known] = left.splice(Math.floor(next() * left.length), 1)
        if (!known) break
        const truth = { row: known.label, headings: known.headings }
        await measure(score, `${file.name} ${known.value}`, bytes, { find: known.value }, truth)
      }
    }
  } finally {
    await browser.close()
  }
  score.print()
}

async function published(folders: readonly string[], part: string): Promise<void> {
  const list: readonly PublicPage[] = JSON.parse(
    readFileSync(new URL('places.json', import.meta.url), 'utf8'),
  )
  const table = new Score(`Public files, values in tables, ${part}`)
  const text = new Score(`Public files, words outside of tables, ${part}`)
  for (const one of list.filter((page) => page.part === part)) {
    const path = folders.map((folder) => join(folder, one.file)).find((path) => existsSync(path))
    if (!path) {
      console.log(`${one.file} is missing. It comes from ${one.source}`)
      continue
    }
    const bytes = readFileSync(path)
    if (createHash('sha256').update(bytes).digest('hex') !== one.sha256)
      throw new Error(`${one.file} has changed.`)
    for (const place of one.places) {
      const near = place.near === undefined ? {} : { near: place.near }
      await measure(
        place.text ? text : table,
        `${one.file} page ${one.page} ${place.find}`,
        bytes,
        { page: one.page, find: place.find, ...near },
        { row: place.row ?? [], headings: place.headings ?? [] },
      )
    }
  }
  table.print()
  text.print()
}

const started = performance.now()
if (flags.part !== 'report' && flags.part !== 'tune')
  throw new RangeError('--part is report or tune.')
if (flags.files.length) await published(flags.files, flags.part)
await (flags.part === 'tune' ? generated(1, 180) : generated(181, 240))
console.log(`${((performance.now() - started) / 1000).toFixed(0)} s`)
