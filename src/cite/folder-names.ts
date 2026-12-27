import { throwIfAborted } from '../abort.ts'
import { escaped } from '../cli/escaped.ts'
import type { Ask, Job } from '../collect/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { maximumFiles } from '../inspect/selected.ts'
import { termsOf } from './find.ts'
import { type Host, openFile, readAll } from './host.ts'
import { Groups, pagesFor, rankNames, summary } from './name-groups.ts'
import { Paper } from './paper.ts'
import type { TablesAnswer, TablesOptions } from './table-types.ts'
import { noPdf, tablesOf, usualCells } from './tables.ts'

export interface TableNameOptions
  extends Pick<TablesOptions, 'limits' | 'signal' | 'maxCells' | 'words' | 'hiddenWords'> {
  /** One search for each phrase. Omit for the most common names. */
  readonly names?: readonly string[]
  /** Show up to this many groups per phrase instead of a short answer. */
  readonly maxNames?: number
}

interface Source {
  name: string
  open: () => Host
}

async function read(
  source: Source,
  options: TableNameOptions,
  include: ReturnType<typeof pagesFor> | undefined,
) {
  const file = await openFile(source.open(), options)
  if (!file.pdf) throw invalidInput(noPdf)
  const paper = await Paper.open(await readAll(file, options), options)
  try {
    return await tablesOf(
      paper,
      { page: undefined, asked: undefined, maxCells: options.maxCells ?? usualCells },
      options.signal,
      undefined,
      include,
    )
  } finally {
    paper.close()
  }
}

function checked(options: TableNameOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Pass an object with names, such as { names: ["Power"] }.')
  checkKeys(
    options,
    ['names', 'maxNames', 'limits', 'signal', 'maxCells', 'words', 'hiddenWords'],
    'option',
  )
  const { names = [], maxNames, maxCells } = options
  if (
    !Array.isArray(names) ||
    names.length > 10 ||
    names.some((name) => typeof name !== 'string' || name.length > 80 || !termsOf(name).length)
  )
    throw invalidInput(
      'Set "names" to a list of up to 10 phrases with words or numbers, each up to 80 letters.',
    )
  if (maxNames !== undefined && (!Number.isSafeInteger(maxNames) || maxNames < 1 || maxNames > 100))
    throw invalidInput('Set "maxNames" to a whole number from 1 to 100.')
  if (maxCells !== undefined && (!Number.isSafeInteger(maxCells) || maxCells < 1))
    throw invalidInput('Set "maxCells" to a whole number from 1.')
  if (
    maxNames === undefined &&
    new TextEncoder().encode(escaped(JSON.stringify(names))).length > 500
  )
    throw invalidInput('These phrases need a longer answer. Ask for fewer names or set "maxNames".')
  return names
}

type Match = ReturnType<typeof summary>
interface Result {
  phrase: string
  files: number
  groups: Match[]
  omitted: number
}

function draftOf(results: Result[]): Job | undefined {
  const values: Record<string, { ask: Ask[] }> = {}
  for (const [i, { phrase, groups }] of results.entries()) {
    for (const [j, { row, heading }] of groups.entries()) {
      const name = phrase
        ? `q${i + 1}${j >= 20 ? ` part ${Math.floor(j / 20) + 1}` : ''}`
        : `name${j + 1}`
      values[name] ??= { ask: [] }
      values[name].ask.push({ ...(row ? { row } : {}), ...(heading ? { heading } : {}) })
    }
  }
  return Object.keys(values).length ? { values } : undefined
}

export async function namesIn(files: readonly Source[], options: TableNameOptions, skipped = 0) {
  const names = checked(options)
  if (!files.length || files.length > maximumFiles) throw invalidInput('Give 1 to 8192 PDF files.')
  const groups = new Groups(names)
  const include = names.length ? pagesFor(groups.searches) : undefined
  const results: Result[] = groups.searches.map(({ phrase }) => ({
    phrase,
    files: 0,
    groups: [],
    omitted: 0,
  }))
  const missing: string[] = []
  const failed: { file: string; reason: string }[] = []
  let scans = 0
  let warnings = 0
  let unread = 0
  let firstNote: { file: string; note: string } | undefined
  for (const [i, source] of files.entries()) {
    throwIfAborted(options.signal)
    let answer: TablesAnswer
    try {
      answer = await read(source, options, include)
    } catch (error) {
      throwIfAborted(options.signal)
      failed.push({
        file: source.name,
        reason:
          error instanceof ImageError
            ? error.message.slice(0, 180)
            : 'Cannot read this PDF. Check the file.',
      })
      continue
    }
    scans += answer.pagesWithoutWords.length
    unread += answer.pagesNotRead.length
    if (answer.notes.length) {
      warnings++
      firstNote ??= { file: source.name, note: answer.notes[0]?.slice(0, 140) ?? '' }
    }
    const id = i + 1
    for (const { page, rows } of answer.tables)
      for (const { values } of rows)
        for (const cell of values) {
          if (cell.isName) continue
          groups.add(id, source.name, page, cell, 'row')
          groups.add(id, source.name, page, cell, 'heading')
        }
    for (const [j, result] of results.entries()) if (groups.matched[j] === id) result.files++
    if (!groups.matched.includes(id)) missing.push(source.name)
  }
  const sorted = groups.groups.map((map, i) => {
    const result = results[i]
    if (result) result.omitted = map.size
    return [...map.values()].sort(rankNames)
  })
  const { maxNames } = options
  const shown: string[] = []
  const problems = failed.slice(0, 3)
  const report = () => ({
    files: files.length,
    skipped,
    ...(failed.length ? { failed: failed.length, problems } : {}),
    ...(warnings
      ? { filesWithNotes: warnings, pagesWithoutWords: scans, pagesNotRead: unread, firstNote }
      : {}),
    ...(groups.omitted ? { namesTooLong: groups.omitted } : {}),
    missing: { count: missing.length, files: shown, omitted: missing.length - shown.length },
    rule: 'All words in any order, including plurals and short forms such as Pwr for power. In numbered groups a row or heading varies by number.',
    review:
      'Names can mean different things. Check units and examples. Each ask uses one example, in group order.',
    more: 'Set maxNames or use --max-names 100. Check missing files with tables.',
    results,
    draft: draftOf(results),
  })
  // Even one token per byte leaves room for the final newline.
  const encoder = new TextEncoder()
  const fits = () =>
    maxNames !== undefined || encoder.encode(escaped(JSON.stringify(report()))).length <= 1998
  while (!fits() && problems.length) problems.pop()
  if (!fits()) firstNote = undefined
  // Leave room for groups even when the file names are long.
  for (const name of missing.slice(0, 20)) {
    shown.push(name)
    if (maxNames === undefined && encoder.encode(escaped(JSON.stringify(shown))).length > 430) {
      shown.pop()
      break
    }
    if (!fits()) {
      shown.pop()
      break
    }
  }
  // Give each phrase a turn before printing more for the first one.
  const done = new Set<number>()
  for (let j = 0; j < (maxNames ?? 20); j++) {
    for (const [i, result] of results.entries()) {
      const group = sorted[i]?.[j]
      if (!group || done.has(i)) continue
      result.groups.push(summary(group, maxNames ?? 3))
      result.omitted--
      if (!fits()) {
        result.groups.pop()
        result.omitted++
        done.add(i)
      }
    }
  }
  return report()
}

export type TableNames = Awaited<ReturnType<typeof namesIn>>

/** A browser can pass the FileList of an input element. */
export function inSelection(
  files: ArrayLike<File>,
  host: (file: File) => Host,
  options: TableNameOptions,
): Promise<TableNames> {
  if (!Number.isSafeInteger(files.length) || files.length > maximumFiles)
    throw invalidInput('Select up to 8192 files.')
  const pdfs = Array.from(files).filter((file) => /\.pdf$/iu.test(file.name))
  return namesIn(
    pdfs.map((file) => ({ name: file.webkitRelativePath || file.name, open: () => host(file) })),
    options,
    files.length - pdfs.length,
  )
}
