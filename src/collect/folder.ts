import { createHash } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { quoted } from '../cite/choose.ts'
import { openPaper } from '../cite/cite.ts'
import { identify, openFile } from '../cite/host.ts'
import { reopenIn } from '../cite/open.ts'
import { madeBy } from '../cite/page.ts'
import type { ReopenedCitation } from '../cite/types.ts'
import { lock } from '../copies/lock.ts'
import { invalidInput } from '../errors.ts'
import { compareNames, type SkippedInput } from '../inspect/collection.ts'
import { nodeInput } from '../view/node.ts'
import { Folder, isInside, keyOf, type SavedLine, sourcesOf } from './disk.ts'
import { answersOf, reasonOf } from './file.ts'
import type { CheckedJob } from './job.ts'
import {
  linesEnd,
  linesHead,
  needsPerson,
  reportEnd,
  reportLine,
  reportStart,
  section,
} from './report.ts'
import { tableHead, tableLines } from './table.ts'
import type { Answer, CollectOptions, FileAnswers, State } from './types.ts'

export interface FolderOptions extends CollectOptions {
  /** After each file, and while another run writes to the same folder. */
  readonly onProgress?: (progress: {
    readonly file: string
    readonly completed: number
    readonly total: number
    readonly waiting?: boolean
  }) => void
}

export interface Collected {
  /** The folder that the names of the files start from. It is in no file of the result. */
  readonly folder: string
  /** Files in the table. */
  readonly files: number
  /** Files of an earlier run whose bytes and job are the same. They were not read again. */
  readonly kept: number
  /** Files of an earlier run that are gone. Their lines are gone too. */
  readonly removed: number
  /** Why files of an earlier run were read again. */
  readonly again?: string
  /** Lines of the table by their state. */
  readonly found: Readonly<Record<State, number>>
  /** Values outside their limits. */
  readonly outside: number
  /** The file of this run that took the longest. */
  readonly slowest?: { readonly file: string; readonly seconds: number }
}

const hashFile = async (path: string, signal: AbortSignal | undefined) => {
  const hash = createHash('sha256')
  const file = await open(path)
  try {
    const buffer = new Uint8Array(1 << 20)
    for (;;) {
      throwIfAborted(signal)
      const { bytesRead } = await file.read(buffer, 0, buffer.length)
      if (!bytesRead) return hash.digest('hex')
      hash.update(buffer.subarray(0, bytesRead))
    }
  } finally {
    await file.close()
  }
}

/** Write the citations and pictures of a file, and then the record that it is finished. */
async function saveFile(folder: Folder, job: string, { file, lines, ...facts }: FileAnswers) {
  const counts = new Map<string, number>()
  const saved: SavedLine[] = []
  for (const line of lines) {
    const { citations, picture, ...rest } = line
    saved.push({ ...rest, ...(await saveEvidence(folder, line, counts)) })
  }
  await folder.finish({ job, file, ...facts, lines: saved })
}

async function saveEvidence(
  folder: Folder,
  { file, name = 'file', citations, picture, item }: Answer,
  counts: Map<string, number>,
): Promise<Pick<SavedLine, 'saved'>> {
  if (!citations.length) return {}
  const count = (counts.get(name) ?? 0) + 1
  counts.set(name, count)
  const place = `${file}/${name}${count > 1 || item !== undefined ? `.${count}` : ''}`
  const citation = `citations/${place}.json`
  await folder.save(
    citation,
    `${JSON.stringify(citations.length === 1 ? citations[0] : citations, null, 2)}\n`,
  )
  if (!picture) return { saved: { citation } }
  const path = `pictures/${place}.${picture.mimeType === 'image/png' ? 'png' : 'jpg'}`
  await folder.save(path, picture.bytes)
  const { width, height } = picture
  return { saved: { citation, picture: path, width, height } }
}

const reasons: Readonly<Record<Exclude<SkippedInput['reason'], 'hidden'>, string>> = {
  symlink: 'This is a link to another place, and it was not followed. Name the file itself.',
  unreadable: 'This could not be read. Look at its access rights.',
  special: 'This is no file and no folder.',
  depth: 'This folder is too deep. Give a folder further inside.',
  'invalid-name': 'This name cannot be used on all systems. Give it another one.',
}

/** The table and the report, from the records of all files. Only one record is in memory. */
async function writeTables(
  folder: Folder,
  names: readonly string[],
  signal: AbortSignal | undefined,
) {
  const counts = { yes: 0, look: 0, unclear: 0, no: 0, failed: 0 }
  let outside = 0
  const each = async (use: (lines: readonly SavedLine[]) => Promise<unknown>) => {
    for (const name of names) {
      throwIfAborted(signal)
      const done = await folder.done(name)
      if (!done) throw invalidInput(`The record of ${quoted(name)} is gone. Start again.`)
      await use(done.lines)
    }
  }
  await folder.write('table.csv', async (write) => {
    await write(tableHead)
    await each(async (lines) => {
      for (const line of lines) {
        counts[line.state]++
        if (line.within === 'no') outside++
      }
      await write(tableLines(lines))
    })
  })
  await folder.write('report.html', async (write) => {
    const files = names.length
    const digest = (text: string) => createHash('sha256').update(text).digest('base64')
    await write(reportStart({ files, counts, outside, madeBy }, digest))
    const isOpen = (line: SavedLine) => needsPerson(line) || line.within === 'no'
    for (const [title, wanted] of [
      ['What needs a person', isOpen],
      ['Everything else', (line: SavedLine) => !isOpen(line)],
    ] as const) {
      await write(section(title) + linesHead)
      await each((lines) => write(lines.filter(wanted).map(reportLine).join('')))
      await write(linesEnd)
    }
    await write(reportEnd)
  })
  return { counts, outside }
}

/**
 * Ask the questions of a job about every file of some folders, and write a table, a report, and a
 * citation with a picture for each value. A stopped run goes on when it is started again.
 */
export async function collectFolder(
  input: string | readonly string[],
  output: string,
  checked: CheckedJob,
  options: FolderOptions,
): Promise<Collected> {
  const { signal, onProgress } = options
  const inputs = typeof input === 'string' ? [input] : input
  if (!inputs.length) throw invalidInput('Name a folder or files to read.')
  const sources = await sourcesOf(inputs, output, signal ? { signal } : {})
  const { base, files, skipped } = sources
  if (!files.length) throw invalidInput('There is no file to read in this folder.')
  await mkdir(dirname(resolve(output)), { recursive: true })
  // Two runs at once would write the same files.
  const free = await lock(output, {
    ...(signal ? { signal } : {}),
    onProgress: () => onProgress?.({ file: '', completed: 0, total: files.length, waiting: true }),
  })
  try {
    const { folder, head } = await Folder.open(output)
    const key = keyOf(checked.job)
    const isSame = await folder.start(head, checked.job, sources)
    // What could not be a file of the run has a line too.
    const others = skipped.flatMap(({ path, reason }): SavedLine[] =>
      reason === 'hidden' ? [] : [{ file: path, state: 'failed', notes: [reasons[reason]] }],
    )
    const names = [...files.map(({ name }) => name), ...others.map(({ file }) => file)].sort(
      compareNames,
    )
    const known = new Set(names)
    let [kept, removed] = [0, 0]
    for (const name of await folder.finished(signal)) {
      if (known.has(name)) continue
      await folder.forget(name)
      removed++
    }
    for (const line of others) {
      await folder.forget(line.file)
      await folder.finish({ job: key, file: line.file, lines: [line] })
    }
    let slowest: Collected['slowest']
    for (const [i, { name, path }] of files.entries()) {
      throwIfAborted(signal)
      const before = await folder.done(name)
      const isDone =
        before?.job === key &&
        // What failed can work with more time or another right to read.
        before.lines.every(({ state }) => state !== 'failed') &&
        before.sha256 !== undefined &&
        before.sha256 === (await hashFile(path, signal).catch(() => undefined))
      if (isDone) kept++
      else {
        await folder.forget(name)
        const start = performance.now()
        const answers = await answersOf({ name, host: nodeInput(path) }, checked, options)
        await saveFile(folder, key, answers)
        const seconds = Math.round(performance.now() - start) / 1000
        if (seconds > (slowest?.seconds ?? -1)) slowest = { file: name, seconds }
      }
      onProgress?.({ file: name, completed: i + 1, total: files.length })
    }
    const { counts, outside } = await writeTables(folder, names, signal)
    return {
      folder: base,
      files: names.length,
      kept,
      removed,
      ...(head && !isSame
        ? {
            again:
              head.madeBy === madeBy
                ? 'The job is another one than in the last run, so all files were read again.'
                : `The last run was made by ${head.madeBy}, so all files were read again.`,
          }
        : {}),
      found: counts,
      outside,
      ...(slowest ? { slowest } : {}),
    }
  } finally {
    await free()
  }
}

export interface Checked {
  /** Citations by their answer. */
  readonly same: Readonly<Record<ReopenedCitation['same'], number>>
  /** The ones that are not confirmed. */
  readonly open: readonly {
    readonly file: string
    readonly citation: string
    readonly same: ReopenedCitation['same']
    readonly reason: string
  }[]
  /** Files of the table that are not in the folder any more. */
  readonly gone: readonly string[]
  /** Files with other bytes than in the run. */
  readonly changed: readonly string[]
  /** Files that are not in the table, when it was about the whole folder. */
  readonly added: readonly string[]
  /** Whether `table.csv` is still the one that the run wrote. */
  readonly table: boolean
}

type Reading = Pick<CollectOptions, 'signal' | 'limits' | 'fonts'>
type Same = Pick<ReopenedCitation, 'same' | 'reason'>

/** Every citation in a file of a result. */
async function citationsIn(folder: Folder, name: string): Promise<readonly unknown[]> {
  const value = await folder.json(name)
  return Array.isArray(value) ? value : [value]
}

/** Look at the citations of one file, which is opened once. */
async function reopened(
  folder: Folder,
  path: string,
  places: readonly string[],
  options: Reading,
  add: (citation: string, answer: Same) => void,
) {
  const failed = (error: unknown): Same => {
    throwIfAborted(options.signal)
    return { same: 'unclear', reason: reasonOf(error) }
  }
  try {
    const file = await openFile(nodeInput(path), options)
    const known = file.pdf
      ? await openPaper(file, options)
      : { identity: await identify(file, options.signal) }
    try {
      for (const place of places)
        for (const citation of await citationsIn(folder, place)) {
          const answer = await reopenIn(citation, () => file, options, known).catch(failed)
          add(place, answer)
        }
    } finally {
      if ('paper' in known) known.paper.close()
    }
  } catch (error) {
    const answer = failed(error)
    for (const place of places) add(place, answer)
  }
}

export interface CheckOptions extends Reading {
  /** The folder of the files, when it has moved. */
  readonly input?: string
}

/** Open every citation of a result again, and say which files are gone, new or other ones. */
export async function checkFolder(
  output: string,
  { input, ...options }: CheckOptions,
): Promise<Checked> {
  const { signal } = options
  const { folder, head } = await Folder.open(output)
  if (!head) throw invalidInput(`"${output}" is no result. It has no "job.json" of a run.`)
  const at = input ?? (head.files === undefined ? undefined : folder.at(head.files))
  if (at === undefined)
    throw invalidInput('This result does not say where its files are. Name their folder too.')
  const { files } = await sourcesOf([at], output, signal ? { signal } : {})
  const paths = new Map(files.map(({ name, path }) => [name, path]))
  const same = { yes: 0, unclear: 0, no: 0 }
  const open: Checked['open'][number][] = []
  const [gone, changed]: [string[], string[]] = [[], []]
  const known = new Set<string>()
  const table = createHash('sha256').update(tableHead)
  for (const name of await folder.finished(signal)) {
    throwIfAborted(signal)
    const done = await folder.done(name)
    if (!done) continue
    known.add(name)
    table.update(tableLines(done.lines))
    const path = paths.get(name)
    if (path === undefined) {
      // A link or a folder in a run has no bytes, and is not missed.
      if (done.sha256 !== undefined) gone.push(name)
      continue
    }
    // A file that failed has no bytes to compare.
    if (done.sha256 === undefined) continue
    if (done.sha256 !== (await hashFile(path, signal).catch(() => undefined))) changed.push(name)
    const places = done.lines.flatMap(({ saved }) =>
      isInside(saved?.citation) && saved.citation.startsWith('citations/') ? [saved.citation] : [],
    )
    if (places.length)
      await reopened(folder, path, places, options, (citation, answer) => {
        same[answer.same]++
        if (answer.same !== 'yes')
          open.push({ file: name, citation, same: answer.same, reason: answer.reason })
      })
  }
  return {
    same,
    open,
    gone,
    changed,
    added: head.whole ? files.flatMap(({ name }) => (known.has(name) ? [] : [name])) : [],
    table:
      table.digest('hex') ===
      (await hashFile(folder.at('table.csv'), signal).catch(() => undefined)),
  }
}
