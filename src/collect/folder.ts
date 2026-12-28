import { createHash } from 'node:crypto'
import { mkdir, open, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { checkCitation } from '../cite/check.ts'
import type { CheckPlaces } from '../cite/check-places.ts'
import { quoted } from '../cite/choose.ts'
import { openPaper } from '../cite/cite.ts'
import { identify, openFile } from '../cite/host.ts'
import { isAboutRows } from '../cite/names-notes.ts'
import { isAboutPicture } from '../cite/notes.ts'
import { reopenIn } from '../cite/open.ts'
import { madeBy } from '../cite/page.ts'
import type { Citation, ReopenedCitation } from '../cite/types.ts'
import { lock } from '../copies/lock.ts'
import { invalidInput } from '../errors.ts'
import { checkHost } from '../host-globals.ts'
import { compareNames, type SkippedInput } from '../inspect/collection.ts'
import { namedPath, pathResolver } from '../inspect/node-input.ts'
import { FileSource } from '../node-source.ts'
import { nodeInput } from '../view/node.ts'
import { type Done, Folder, hashOf, keyOf, placeOf, type SavedLine, sourcesOf } from './disk.ts'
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
import { type Saved, tableHead, tableLines } from './table.ts'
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

/** Saved names are untrusted. Use the same checks for paths and links as the reader. */
async function companionHash(path: string, name: string, signal?: AbortSignal) {
  const resolver = pathResolver(dirname(path), basename(path))
  const file = await resolver.resolve({ kind: 'relative-name', name }, signal ? { signal } : {})
  if (!(file?.source instanceof FileSource)) return
  return hashFile(file.source.path, signal)
}

/** Whether a file of the result is still the one that was written. */
const isWritten = async (folder: Folder, name: string, sha256?: string, signal?: AbortSignal) =>
  sha256 === (await hashFile(folder.at(name), signal).catch(() => undefined))

/** Whether the citations and pictures of a finished file are all there. They are not opened. */
async function hasEvidence(folder: Folder, { lines }: Done, signal?: AbortSignal) {
  for (const { saved } of lines) {
    if (!saved) continue
    const { citation, citationSha256, picture, pictureSha256, spectra, spectraSha256 } = saved
    if (!(await isWritten(folder, citation, citationSha256, signal))) return false
    if (picture && !(await isWritten(folder, picture, pictureSha256, signal))) return false
    if (spectra && !(await isWritten(folder, spectra, spectraSha256, signal))) return false
  }
  return true
}

async function unchanged(path: string, done: Done, signal?: AbortSignal) {
  if (!done.sha256 || done.sha256 !== (await hashFile(path, signal))) return false
  for (const { name, sha256 } of done.companions ?? [])
    if (sha256 !== (await companionHash(path, name, signal))) return false
  return true
}

/** Write the citations and pictures of a file, and then the record that it is finished. */
async function saveFile(
  folder: Folder,
  job: string,
  { file, lines, ...facts }: FileAnswers,
  companions: Done['companions'],
) {
  const counts = new Map<string, number>()
  const saved: SavedLine[] = []
  for (const line of lines) {
    const { citations, picture, spectraCsv: _csv, ...rest } = line
    saved.push({ ...rest, ...(await saveEvidence(folder, line, counts)) })
  }
  await folder.finish({
    job,
    file,
    ...facts,
    ...(companions?.length ? { companions } : {}),
    lines: saved,
  })
}

async function saveEvidence(
  folder: Folder,
  { file, name = 'file', citations, picture, item, spectraCsv }: Answer,
  counts: Map<string, number>,
): Promise<Pick<SavedLine, 'saved'>> {
  if (!citations.length) return {}
  const count = (counts.get(name) ?? 0) + 1
  counts.set(name, count)
  const place = `${file}/${name}${count > 1 || item !== undefined ? `.${count}` : ''}`
  const citation = `citations/${place}.json`
  const json = `${JSON.stringify(citations.length === 1 ? citations[0] : citations, null, 2)}\n`
  await folder.save(citation, json)
  const spectra = `pictures/${file}/${name}.csv`
  if (spectraCsv) await folder.save(spectra, spectraCsv)
  const saved = {
    citation,
    citationSha256: hashOf(json),
    ...(spectraCsv ? { spectra, spectraSha256: hashOf(spectraCsv) } : {}),
  }
  if (!picture) return { saved }
  const path = `pictures/${place}.${picture.mimeType === 'image/png' ? 'png' : 'jpg'}`
  await folder.save(path, picture.bytes)
  const { width, height } = picture
  return { saved: { ...saved, picture: path, pictureSha256: hashOf(picture.bytes), width, height } }
}

export const reasons: Readonly<Record<Exclude<SkippedInput['reason'], 'hidden'>, string>> = {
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
  const each = async (use: (lines: readonly SavedLine[], source?: string) => Promise<unknown>) => {
    for (const name of names) {
      throwIfAborted(signal)
      const done = await folder.done(name)
      if (!done) throw invalidInput(`The record of ${quoted(name)} is gone. Start again.`)
      await use(done.lines, done.sha256)
    }
  }
  await folder.write('table.csv', async (write) => {
    await write(tableHead)
    await each(async (lines, source) => {
      for (const line of lines) {
        counts[line.state]++
        if (line.within === 'no') outside++
      }
      await write(tableLines(lines, source))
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
  plan?: CheckPlaces,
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
    const key = keyOf(checked.job, madeBy)
    const isSame = await folder.start(head, checked.job, sources)
    // What could not be a file of the run has a line too.
    const others = new Map(
      skipped.filter((one) => one.reason !== 'hidden').map((one) => [one.path, one.reason]),
    )
    const names = [...files.map(({ name }) => name), ...others.keys()].sort(compareNames)
    const known = new Set(names)
    let [kept, removed, incomplete] = [0, 0, 0]
    for (const name of await folder.finished(signal)) {
      if (known.has(name)) continue
      await folder.forget(name)
      removed++
    }
    for (const [file, reason] of others) {
      if (reason === 'hidden') continue
      await folder.forget(file)
      await folder.finish({
        job: key,
        file,
        skipped: reason,
        lines: [{ file, state: 'failed', notes: [reasons[reason]] }],
      })
    }
    let slowest: Collected['slowest']
    for (const [i, { name, path }] of files.entries()) {
      throwIfAborted(signal)
      const before = await folder.done(name)
      const isRead =
        before?.job === key &&
        // What failed can work with more time or another right to read.
        before.lines.every(({ state }) => state !== 'failed') &&
        (await unchanged(path, before, signal).catch(() => false))
      const isDone = isRead && (await hasEvidence(folder, before, signal))
      // A stop is no sign of a change, and the record is still good.
      throwIfAborted(signal)
      if (isRead && !isDone) incomplete++
      if (isDone) {
        kept++
        if (plan) await savedPlaces(plan, folder, before, path, signal)
      } else {
        await folder.forget(name)
        const start = performance.now()
        const beside = new Set<string>()
        const answers = await answersOf(
          { name, host: nodeInput(path), companions: beside },
          checked,
          options,
        )
        const companions = []
        for (const name of [...beside].sort()) {
          throwIfAborted(signal)
          // An unreadable companion must never allow reuse.
          const sha256 = await companionHash(path, name, signal).catch(() => undefined)
          companions.push({ name, sha256: sha256 ?? '' })
        }
        // A broken PDF can fail before it has an identity. Its bytes still count.
        const sha256 = answers.sha256 ?? (await hashFile(path, signal).catch(() => undefined))
        await saveFile(folder, key, sha256 ? { ...answers, sha256 } : answers, companions)
        if (plan)
          plan.evidence(
            { name, open: () => FileSource.open(path, options) },
            answers.lines.flatMap(({ state, citations }) => doubtful(state, citations)),
          )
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
        : incomplete
          ? {
              again:
                incomplete === 1
                  ? 'The citations or pictures of 1 file were missing or changed, so it was read again.'
                  : `The citations or pictures of ${incomplete} files were missing or changed, so they were read again.`,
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

/** Check the same bytes that are opened below. */
async function citationsIn(folder: Folder, saved: Saved): Promise<readonly unknown[]> {
  const value = await folder.json(saved.citation, saved.citationSha256)
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

/** Look at the citations of one file, which is opened once. */
async function reopened(
  folder: Folder,
  path: string,
  places: readonly Saved[],
  options: Reading,
  add: (citation: string, answer: Same) => void,
) {
  const failed = (error: unknown): Same => {
    throwIfAborted(options.signal)
    checkHost(error)
    return { same: 'unclear', reason: reasonOf(error) }
  }
  try {
    const file = await openFile(nodeInput(path), options)
    const known = file.pdf
      ? await openPaper(file, options)
      : { identity: await identify(file, options.signal) }
    try {
      for (const saved of places) {
        const place = saved.citation
        const citations = await citationsIn(folder, saved)
        if (!citations.length) {
          add(place, {
            same: 'no',
            reason: 'The citation is missing, empty or changed. Run the job again.',
          })
          continue
        }
        const { picture, pictureSha256, spectra, spectraSha256 } = saved
        if (picture && !(await isWritten(folder, picture, pictureSha256, options.signal))) {
          add(place, {
            same: 'no',
            reason: `The picture ${quoted(picture)} is missing or changed. Run the job again.`,
          })
          continue
        }
        if (spectra && !(await isWritten(folder, spectra, spectraSha256, options.signal))) {
          add(place, {
            same: 'no',
            reason: 'The spectra are missing or changed. Run the job again.',
          })
          continue
        }
        for (const citation of citations) {
          const answer = await reopenIn(citation, () => file, options, known).catch(failed)
          add(place, answer)
        }
      }
    } finally {
      if ('paper' in known) known.paper.close()
    }
  } catch (error) {
    const answer = failed(error)
    for (const place of places) add(place.citation, answer)
  }
}

export interface CheckOptions extends Reading {
  /** The folder of the files, when it has moved. */
  readonly input?: string
}

const wanted = (state: State) => state === 'look' || state === 'unclear' || state === 'no'

/** The places of a line that a person must look at. The doubt can be about its unit or its limit. */
function doubtful(state: State, citations: readonly Citation[]) {
  if (!wanted(state)) return []
  const open = citations.filter(({ notes }) =>
    notes.some((note) => !isAboutRows(note) && !isAboutPicture(note)),
  )
  return state === 'unclear' ? citations : open.length ? open : citations.slice(0, 1)
}

/** The source path comes from the input folder. A saved citation never chooses a file. */
async function savedPlaces(
  plan: CheckPlaces,
  folder: Folder,
  done: Done,
  path: string,
  signal?: AbortSignal,
) {
  const places = []
  for (const { saved, state } of done.lines) {
    if (!saved || !wanted(state)) continue
    throwIfAborted(signal)
    const all = await citationsIn(folder, saved)
    if (!all.length) throw invalidInput('A citation is missing or changed. Run the job again.')
    for (const citation of doubtful(state, all.map(checkCitation))) {
      if (citation.file.sha256 !== done.sha256)
        throw invalidInput('A citation belongs to another file. Run the job in a new folder.')
      places.push(citation)
    }
  }
  plan.evidence(
    { name: done.file, open: () => FileSource.open(path, signal ? { signal } : {}) },
    places,
  )
}

/** Open every citation of a result again, and say which files are gone, new or other ones. */
export async function checkFolder(
  output: string,
  { input, ...options }: CheckOptions,
  plan?: CheckPlaces,
): Promise<Checked> {
  const { signal } = options
  const { folder, head } = await Folder.open(output)
  if (!head) throw invalidInput(`"${output}" is no result. It has no "job.json" of a run.`)
  const at = input ?? (head.files === undefined ? undefined : folder.at(head.files))
  if (at === undefined)
    throw invalidInput('This result does not say where its files are. Name their folder too.')
  // A result about single files needs only these. Its folder can be a whole project.
  const base = await namedPath(at)
  const isNamed = !head.whole && (await stat(base)).isDirectory()
  const { files, skipped } = isNamed
    ? { files: [], skipped: [] }
    : await sourcesOf([base], output, signal ? { signal } : {})
  const reasons = new Map(skipped.map((one) => [one.path, one.reason]))
  const paths = new Map(files.map(({ name, path }) => [name, path]))
  const same = { yes: 0, unclear: 0, no: 0 }
  const open: Checked['open'][number][] = []
  const [gone, changed]: [string[], string[]] = [[], []]
  const known = new Set<string>()
  const table = createHash('sha256').update(tableHead)
  // The records name the version that made them, and not the one that looks at them now.
  const job = keyOf(head.job, head.madeBy)
  for (const name of await folder.finished(signal)) {
    throwIfAborted(signal)
    const done = await folder.done(name)
    if (!done) continue
    known.add(name)
    table.update(tableLines(done.lines, done.sha256))
    const { path, reason } = isNamed
      ? await placeOf(base, done)
      : { path: paths.get(name), reason: reasons.get(name) }
    const matches =
      path !== undefined &&
      done.job === job &&
      (await unchanged(path, done, signal).catch(() => false))
    if (plan && !matches) {
      plan.total += done.lines.filter(({ saved, state }) => saved && wanted(state)).length
      plan.notes.add('Restore missing or changed files before checking their pictures.')
    }
    if (path === undefined) {
      if (!reason) gone.push(name)
      else if (done.skipped !== reason || done.job !== job) changed.push(name)
      continue
    }
    if (!matches) changed.push(name)
    else if (plan) await savedPlaces(plan, folder, done, path, signal)
    const places = done.lines.flatMap(({ saved }) => saved ?? [])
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
