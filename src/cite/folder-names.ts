import { throwIfAborted } from '../abort.ts'
import type { Ask, Job } from '../collect/types.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { maximumFiles } from '../inspect/selected.ts'
import { termsOf } from './find.ts'
import { type Host, openFile, readAll } from './host.ts'
import { Groups, joinedWords, overNames, pagesFor, rankNames, summary } from './name-groups.ts'
import { Paper, type Word } from './paper.ts'
import type { TablesOptions } from './table-types.ts'
import { noPdf, tablesOf, usualCells } from './tables.ts'

export interface TableNameOptions
  extends Pick<TablesOptions, 'limits' | 'signal' | 'maxCells' | 'words' | 'hiddenWords'> {
  /** One search for each phrase. Omit for the most common names. */
  readonly names?: readonly string[]
  /** Show up to this many groups per phrase instead of a short answer. */
  readonly maxNames?: number
  /** Without names a spread of 30 files and 20 pages each is read. Set true to read all. */
  readonly all?: boolean
}

interface Source {
  name: string
  open: () => Host
}

/** Include both ends, with equal steps between them. */
function spread(count: number, limit: number) {
  const size = Math.min(count, limit)
  return Array.from({ length: size }, (_, i) =>
    Math.round((i * (count - 1)) / Math.max(1, size - 1)),
  )
}

async function read(source: Source, options: TableNameOptions, groups: Groups, isSample: boolean) {
  const file = await openFile(source.open(), options)
  if (!file.pdf) throw invalidInput(noPdf)
  const paper = await Paper.open(await readAll(file, options), options)
  try {
    const include = options.names?.length ? pagesFor(groups.searches) : undefined
    // Keep the positions for the first few tables. The table reader releases each page.
    const kept = new Map<number, readonly Word[]>()
    let left = 12_000
    let count = 0
    function selected(words: readonly Word[]) {
      if (!include?.(words)) return false
      if (words.length <= left) {
        kept.set(count, words)
        left -= words.length
      }
      count++
      return true
    }
    const answer = await tablesOf(
      paper,
      { page: undefined, asked: undefined, maxCells: options.maxCells ?? usualCells },
      options.signal,
      undefined,
      include ? selected : undefined,
      isSample ? spread(paper.count, 20).map((i) => i + 1) : undefined,
    )
    const tables = []
    const byPage = Map.groupBy(answer.tables, (table) => table.page)
    // Each selected page gives tables or a page number without tables, in reading order.
    // At the cell limit, a page can give neither. In that case read the words again.
    const pages = [...byPage.keys(), ...answer.pagesWithoutTables].sort((a, b) => a - b)
    for (const [i, page] of pages.entries()) {
      const found = byPage.get(page)
      if (!found) continue
      throwIfAborted(options.signal)
      const saved = pages.length === count ? kept.get(i) : undefined
      const words = saved ?? (include ? (await paper.text(page)).words : [])
      for (const table of found) {
        const joins = joinedWords(words, table, groups.searches)
        tables.push({ ...table, joins, each: include ? overNames(table, words) : undefined })
      }
      paper.forget(page)
    }
    return { ...answer, tables }
  } finally {
    paper.close()
  }
}

function checked(options: TableNameOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Pass an object with names, such as { names: ["Power"] }.')
  checkKeys(
    options,
    ['all', 'names', 'maxNames', 'limits', 'signal', 'maxCells', 'words', 'hiddenWords'],
    'option',
  )
  if (options.all !== undefined && typeof options.all !== 'boolean')
    throw invalidInput('Set "all" to true or false.')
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
  return names
}

type Match = ReturnType<typeof summary>
interface Result {
  phrase: string
  files: number
  groups: Match[]
  omitted: number
  /** Files with more values for the phrase than the draft asks for. It takes the first answer of a file. */
  filesWithMore: number
  missing: { count: number; files: string[] }
}

function draftOf(results: Result[]): Job | undefined {
  const entries: [string, { ask: Ask[] }][] = []
  const used = new Set<string>()
  function add(phrase: string, groups: Match[]) {
    const base =
      phrase
        .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
        .replace(/^[ _-]+/u, '')
        .trimEnd() || 'value'
    const asks: Ask[] = []
    for (const group of groups) {
      if (group.columns || group.nameOnly) continue
      for (const { row, each, heading } of [group, ...(group.alternatives ?? [])])
        asks.push({
          ...(each ? { each } : {}),
          ...(row ? { row } : {}),
          ...(heading ? { heading } : {}),
        })
    }
    // The first answer counts, and a question for one row must not hide the other rows.
    asks.sort((a, b) => Number(!a.each) - Number(!b.each))
    for (let i = 0; i < asks.length; i += 20) {
      const part = i ? ` part ${i / 20 + 1}` : ''
      let name = ''
      for (let j = 1; ; j++) {
        const suffix = j === 1 ? part : `${part} ${j}`
        name =
          Array.from(base)
            .slice(0, 60 - suffix.length)
            .join('')
            .trimEnd() + suffix
        if (!used.has(name.toLowerCase())) break
      }
      used.add(name.toLowerCase())
      entries.push([name, { ask: asks.slice(i, i + 20) }])
    }
  }
  for (const { phrase, groups } of results) {
    if (phrase) add(phrase, groups)
    else {
      for (const group of groups) {
        const label = group[group.by]
        add(typeof label === 'string' ? label : (label?.join(' ') ?? ''), [group])
      }
    }
  }
  if (entries.length > 100)
    throw invalidInput(
      'The draft needs over 100 values. Ask for fewer names or use a longer phrase.',
    )
  return entries.length ? { values: Object.fromEntries(entries) } : undefined
}

export async function namesIn(files: readonly Source[], options: TableNameOptions, skipped = 0) {
  const names = checked(options)
  if (!files.length || files.length > maximumFiles) throw invalidInput('Give 1 to 8192 PDF files.')
  const groups = new Groups(names)
  const results: Result[] = groups.searches.map(({ phrase }) => ({
    phrase,
    files: 0,
    groups: [],
    omitted: 0,
    filesWithMore: 0,
    missing: { count: 0, files: [] },
  }))
  const missing: string[] = []
  const failed: { file: string; reason: string }[] = []
  let scans = 0
  let warnings = 0
  let unread = 0
  let firstNote: { file: string; note: string } | undefined
  // A search has to read everything, or "no match" would be about the sample only.
  const isSample = !names.length && !options.all
  const indices = spread(files.length, isSample ? 30 : files.length)
  for (const i of indices) {
    const source = files[i]
    if (!source) continue
    throwIfAborted(options.signal)
    let answer: Awaited<ReturnType<typeof read>>
    try {
      answer = await read(source, options, groups, isSample)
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
    for (const table of answer.tables)
      groups.addTable(id, source.name, table, table.joins, table.each)
    for (const [j, result] of results.entries()) {
      if (groups.matched[j] === id) result.files++
      else {
        result.missing.count++
        if (result.missing.files.length < 3) result.missing.files.push(source.name)
      }
    }
    if (!groups.matched.includes(id)) missing.push(source.name)
  }
  const limit = options.maxNames ?? (names.length > 1 ? 5 : 10)
  for (const [i, result] of results.entries()) {
    const sorted = [...(groups.groups[i]?.values() ?? [])].sort(rankNames)
    result.groups = sorted
      .slice(0, limit)
      .map((group) => summary(group, Math.max(3, options.maxNames ?? 3)))
    result.omitted = sorted.length - result.groups.length
    // Without a phrase, each group has a value of its own.
    if (result.phrase) result.filesWithMore = groups.more[i]?.files ?? 0
  }
  return {
    files: indices.length,
    totalFiles: files.length,
    ...(isSample ? { pagesPerFile: 20 } : {}),
    skipped,
    ...(failed.length ? { failed: failed.length, problems: failed.slice(0, 3) } : {}),
    ...(warnings
      ? { filesWithNotes: warnings, pagesWithoutWords: scans, pagesNotRead: unread, firstNote }
      : {}),
    ...(groups.omitted ? { namesTooLong: groups.omitted } : {}),
    missing: {
      count: missing.length,
      files: missing.slice(0, 20),
      omitted: Math.max(0, missing.length - 20),
    },
    rule: 'All words in any order, including plurals and short forms such as Pwr for power. Numbered names vary by number.',
    review:
      'Check each question. Names can mean different things. Ranges include all crossings and doubts.',
    more: isSample
      ? 'Use --all for every page and file, --max-names 100 for more groups.'
      : 'Use --max-names 100 for more groups.',
    results,
    draft: draftOf(results),
  }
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
