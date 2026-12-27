/**
 * Open files with PureJsImage and with readers that share no code with it, compare the stored values, and report
 * only what is new. See README.md.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { Difference, OtherAnswer, OurAnswer } from './ours.ts'

const here = import.meta.dirname
const repository = resolve(here, '../..')
const usage = `node benchmark/readers/compare.ts FOLDER... --state STATE.json --report REPORT.md
  --package DIR     a built PureJsImage, to try another version (default: this checkout)
  --python FILE     Python with the readers that README.md names (default: python3)
  --catalog FILE    cases.jsonl of PureJsImage-corpus, to name the source of each file
  --jobs 4          files at once
  --seconds 60      time for one file and one reader
  --memory 3000     MB for one process
  --for 300         stop after this many seconds. The next run goes on from there.
  --only TEXT       only files whose path matches this regular expression, even if they are known`

export const statuses = [
  'equal',
  'different, known reason',
  'different',
  'refused by us',
  'refused by the other',
  'refused by both',
  'no second reader',
  'took too long',
] as const
export type Status = (typeof statuses)[number]

/** What one run found out about one file. */
export interface Result {
  readonly status: Status
  readonly format: string
  /** Who made the file, as far as it says so. */
  readonly source: string
  readonly reader?: string
  /** The reader for measured data that our library used. */
  readonly ourReader?: string
  readonly message?: string
  readonly differences?: readonly Difference[]
  /** What the further readers say when the first one and we do not agree. */
  readonly others?: readonly { readonly reader: string; readonly says: string }[]
  readonly notes?: readonly string[]
  readonly max?: number
  readonly mean?: number
  readonly samples?: number
  readonly seconds?: number
}

interface Entry {
  hash: string
  size: number
  time: number
  /** Versions that made the result. */
  key?: string
  result?: Result
  /** The result at the last report, when it was another one. */
  was?: Result | null
}

export interface State {
  versions?: Record<string, string>
  files: Record<string, Entry>
}

/** One entry of reasons.json. Every given field has to fit. */
export interface Reason {
  /** Regular expression for the path. */
  readonly files: string
  readonly status?: Status
  readonly what?: readonly Difference['what'][]
  /** Regular expression for the message, or for the note of each difference. */
  readonly says?: string
  /** Largest difference that this reason explains. */
  readonly max?: number
  readonly why: string
  readonly right: 'ours' | 'the other' | 'both' | 'neither'
  readonly evidence: string
}

export interface Limit {
  readonly max: number
  readonly mean: number
  readonly from: string
}
export interface Reasons {
  /** Largest and mean difference of two other decoders, for each lossy format. */
  readonly limits: Readonly<Record<string, Limit>>
  readonly reasons: readonly Reason[]
}

// ---- judging -------------------------------------------------------------------------------------------------

/** Leave out differences of a lossy photo that two other decoders have as well. */
export function outside(answer: OurAnswer, limit: Limit | undefined): readonly Difference[] {
  return answer.differences.filter(
    ({ what, max = Infinity, mean = Infinity }) =>
      what !== 'values' || !limit || max > limit.max || mean > limit.mean,
  )
}

/** Compare with one reader. `undefined` means that this reader has no answer. */
function verdict(other: OtherAnswer, ours: OurAnswer, limits: Reasons['limits']) {
  if (ours.refused) return 'refused' as const
  return outside(ours, other.lossy ? limits[other.limit ?? other.format ?? ''] : undefined).length
    ? ('different' as const)
    : ('equal' as const)
}

export function reasonFor(
  path: string,
  result: Result,
  reasons: readonly Reason[],
): Reason | undefined {
  const { status, differences = [], message = '' } = result
  if (status !== 'different' && status !== 'refused by us') return
  return reasons.find((reason) => {
    if (!new RegExp(reason.files).test(path)) return false
    if ((reason.status ?? 'different') !== status) return false
    if (reason.what && !differences.every(({ what }) => reason.what?.includes(what))) return false
    if (reason.max !== undefined && (result.max ?? 0) > reason.max) return false
    if (!reason.says) return true
    const says = new RegExp(reason.says)
    return says.test([message, ...differences.map(({ note = '' }) => note)].join('\n'))
  })
}

export const withReason = (path: string, result: Result, reasons: readonly Reason[]): Status =>
  result.status === 'different' && reasonFor(path, result, reasons)
    ? 'different, known reason'
    : result.status

// ---- files ---------------------------------------------------------------------------------------------------

const stores = new Set(['.zarray', '.zgroup', 'zarr.json'])

/** Every file, and every Zarr store as one. */
async function* filesOf(folder: string): AsyncGenerator<string> {
  const entries = await readdir(folder, { withFileTypes: true })
  if (entries.some(({ name }) => stores.has(name))) {
    yield folder
    return
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith('.git')) continue
    const path = join(folder, entry.name)
    if (entry.isDirectory()) yield* filesOf(path)
    else if (entry.isFile()) yield path
  }
}

async function everyFile(folder: string): Promise<string[]> {
  const found = []
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) found.push(join(entry.parentPath, entry.name))
  return found.sort()
}

async function hashInto(path: string, hash: ReturnType<typeof createHash>) {
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) hash.update(chunk)
}

/** The hash of a file, or the one from the last run if its size and time are the same. */
async function identify(path: string, before: Entry | undefined): Promise<Entry> {
  const info = await stat(path)
  const members = info.isDirectory() ? await everyFile(path) : [path]
  let size = 0
  let time = 0
  for (const member of members) {
    const { size: bytes, mtimeMs } = await stat(member)
    size += bytes
    time = Math.max(time, mtimeMs)
  }
  if (before && before.size === size && before.time === time) return before
  const hash = createHash('sha256')
  for (const member of members) {
    if (member !== path) hash.update(`${relative(path, member)}\0`)
    await hashInto(member, hash)
  }
  const found = hash.digest('hex')
  return { ...(before?.hash === found ? before : {}), hash: found, size, time }
}

// ---- processes -----------------------------------------------------------------------------------------------

/** Memory of a process and its children, in MB. Linux only. Elsewhere there is no limit. */
function memoryOf(pid: number): number {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    const own = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024
    const children = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim()
    return children
      ? own + children.split(' ').reduce((sum, child) => sum + memoryOf(Number(child)), 0)
      : own
  } catch {
    return 0
  }
}

type Reply<T> =
  | { readonly answer: T }
  | { readonly failed: 'time' | 'memory' | 'ended'; readonly message: string }

/** A process that answers one line of JSON with another. A new one starts after a failure. */
class Side<T> {
  #child: ChildProcess | undefined
  #lines: AsyncIterator<string> | undefined
  #served = 0
  #errors = ''
  readonly command: readonly string[]
  readonly limits: { readonly seconds: number; readonly memory: number }
  constructor(
    command: readonly string[],
    limits: { readonly seconds: number; readonly memory: number },
  ) {
    this.command = command
    this.limits = limits
  }

  #start() {
    const [program = '', ...args] = this.command
    // A group of its own, so that FFmpeg and ImageMagick end with it.
    const child = spawn(program, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      cwd: '/',
    })
    child.stderr.on('data', (data) => {
      this.#errors = (this.#errors + data).slice(-400)
    })
    child.stdin.on('error', () => undefined)
    child.on('error', () => undefined)
    this.#child = child
    this.#lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    this.#served = 0
    return child
  }

  stop() {
    const child = this.#child
    this.#child = undefined
    if (!child?.pid || child.exitCode !== null) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // It has just ended.
    }
  }

  async ask(request: object): Promise<Reply<T>> {
    const child = this.#child ?? this.#start()
    this.#errors = ''
    let failed: 'time' | 'memory' | undefined
    const started = performance.now()
    const watch = setInterval(() => {
      if (performance.now() - started > this.limits.seconds * 1000) failed = 'time'
      else if (child.pid && memoryOf(child.pid) > this.limits.memory) failed = 'memory'
      if (failed) this.stop()
    }, 200)
    child.stdin?.write(`${JSON.stringify(request)}\n`)
    const line = await this.#lines?.next()
    clearInterval(watch)
    if (line && !line.done && !failed) {
      const answer: T = JSON.parse(line.value)
      // Memory that a large file leaves behind must not count for the next one.
      if (++this.#served >= 200 || (child.pid && memoryOf(child.pid) > this.limits.memory / 3))
        this.stop()
      return { answer }
    }
    this.stop()
    const messages = {
      time: `no answer after ${this.limits.seconds} s`,
      memory: `more than ${this.limits.memory} MB of memory`,
      ended: `the process ended. ${this.#errors.trim().split('\n').at(-1) ?? ''}`.trim(),
    }
    return { failed: failed ?? 'ended', message: messages[failed ?? 'ended'] }
  }
}

// ---- one file ------------------------------------------------------------------------------------------------

interface Sides {
  readonly other: Side<OtherAnswer & { source?: string }>
  readonly ours: Side<OurAnswer>
  readonly dump: string
}

export async function judge(
  path: string,
  { other, ours, dump }: Sides,
  limits: Reasons['limits'],
): Promise<Result> {
  const started = performance.now()
  let first:
    | { other: OtherAnswer; ours: OurAnswer; verdict: 'equal' | 'different' | 'refused' }
    | undefined
  let refusal: string | undefined
  let ourRefusal: { message: string; format?: string } | undefined
  let late: string | undefined
  let format = 'unknown'
  let source = 'unknown'
  let ourReader: string | undefined
  const others: { reader: string; says: string }[] = []
  for (let turn = 0, left = 1; left > 0; turn++) {
    const reply = await other.ask({ path, dump, turn })
    let answer: OtherAnswer & { source?: string }
    if ('failed' in reply) {
      // A later reader can still open it.
      answer = { format: null, refused: reply.message, left: turn < 2 ? 1 : 0 }
      if (reply.failed === 'time' && turn === 0) late = `the other reader: ${reply.message}`
    } else answer = reply.answer
    if (answer.none) {
      if (turn > 0) break
      left = 0
    } else left = answer.left ?? 0
    if (answer.format) format = answer.format
    if (answer.source) source = answer.source
    const name = answer.reader ?? 'the other reader'
    if (answer.refused) refusal ??= `${name}: ${answer.refused}`
    if (answer.refused && (turn > 0 || left > 0)) {
      if (turn > 0) others.push({ reader: name, says: `refused: ${answer.refused}` })
      if (left > 0 || first || ourRefusal) continue
    }
    const mine = await ours.ask({ path, dump, other: answer })
    if ('failed' in mine) {
      if (mine.failed === 'time') late ??= `PureJsImage: ${mine.message}`
      ourRefusal = { message: mine.message, format }
      if (answer.images)
        first = {
          other: answer,
          ours: { refused: mine.message, differences: [], samples: 0, max: 0, mean: 0, notes: [] },
          verdict: 'refused',
        }
      break
    }
    const found = mine.answer
    if (format === 'unknown' && found.format) format = found.format
    if (found.reader) ourReader = found.reader
    if (found.refused)
      ourRefusal ??= { message: found.refused, ...(found.format ? { format: found.format } : {}) }
    if (!answer.images) {
      first ??= undefined
      break
    }
    const says = verdict(answer, found, limits)
    if (!first) {
      first = { other: answer, ours: found, verdict: says }
      if (says !== 'different') break
      continue
    }
    const open = first.ours.differences
    if (says === 'equal' && (answer.lossy || open.every(({ what }) => what !== 'values'))) {
      // Two decoders of a lossy format may differ, and a reader can lay out or name an array in its own way.
      // One that agrees with us is enough. Different numbers of exact data always need a reason.
      others.push({
        reader: first.other.reader ?? 'the other reader',
        says: answer.lossy
          ? `values, up to ${first.ours.max}`
          : [...new Set(open.map(({ what }) => what))].join('; '),
      })
      first = { other: answer, ours: found, verdict: says }
      break
    }
    others.push({
      reader: name,
      says:
        says === 'equal'
          ? 'the same as ours'
          : outside(found, answer.lossy ? limits[answer.limit ?? format] : undefined)
              .map(({ what, count, of, max }) =>
                count ? `${what} ${count} of ${of}, up to ${max}` : what,
              )
              .slice(0, 3)
              .join('; '),
    })
  }
  const seconds = Math.round((performance.now() - started) / 100) / 10
  const base = { format, source, seconds, ...(ourReader ? { ourReader } : {}) }
  if (!first) {
    const status: Status = late
      ? 'took too long'
      : refusal
        ? ourRefusal
          ? 'refused by both'
          : 'refused by the other'
        : ourRefusal
          ? 'refused by both'
          : 'no second reader'
    const message =
      late ??
      [ourRefusal && `PureJsImage: ${ourRefusal.message}`, refusal].filter(Boolean).join(' | ')
    // Without a second reader a refusal is still ours.
    return {
      ...base,
      status: !refusal && ourRefusal && !late ? 'no second reader' : status,
      ...(message ? { message } : {}),
    }
  }
  const { ours: found, other: theirs } = first
  const common = {
    ...base,
    ...(theirs.reader ? { reader: theirs.reader } : {}),
    ...(others.length ? { others } : {}),
    ...(found.notes.length ? { notes: found.notes } : {}),
    samples: found.samples,
    max: found.max,
    mean: found.mean,
  }
  if (found.refused)
    return {
      ...common,
      status: late ? 'took too long' : 'refused by us',
      message: late ?? found.refused,
    }
  const differences = outside(found, theirs.lossy ? limits[theirs.limit ?? format] : undefined)
  if (!differences.length) return { ...common, status: 'equal' }
  return { ...common, status: 'different', differences }
}

// ---- report --------------------------------------------------------------------------------------------------

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ')
const short = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 90 ? `${text.slice(0, 87)}...` : text
}

export function describe(result: Result): string {
  const parts = (result.differences ?? [])
    .slice(0, 3)
    .map(({ what, image, ours, other, count, of, max, note }) =>
      [
        image && image !== 'frame 0' && image !== '0' ? `${what} of ${image}` : what,
        count ? `${count} of ${of}, up to ${Number(max).toPrecision(4)}` : '',
        ours === undefined ? '' : `ours ${short(ours)}, other ${short(other)}`,
        note ?? '',
      ]
        .filter(Boolean)
        .join(', '),
    )
  if (parts.length && result.reader) parts[0] = `${result.reader}: ${parts[0]}`
  if (result.message) parts.push(result.message)
  for (const { reader, says } of result.others ?? []) parts.push(`${reader}: ${says}`)
  return parts.join('. ')
}

export interface News {
  readonly path: string
  readonly before: Status | undefined
  readonly now: Status
  readonly result: Result
}

/** What is not the same as at the last report. */
export function newsOf(state: State, reasons: readonly Reason[]): News[] {
  const found: News[] = []
  for (const [path, { result, was }] of Object.entries(state.files)) {
    if (!result || was === undefined) continue
    const now = withReason(path, result, reasons)
    const before = was ? withReason(path, was, reasons) : undefined
    if (now !== before || (now === 'different' && was && describe(result) !== describe(was)))
      found.push({ path, before, now, result })
  }
  return found
}

/** News that must stop a nightly run: a difference without a reason, or a file that opened before. */
export const isBad = ({ now, before }: News) =>
  now === 'different' ||
  (now === 'refused by us' && before !== undefined && before !== 'refused by both') ||
  (now === 'took too long' && before !== undefined)

interface Stable {
  readonly name: string
  /** Names that a result can have for this format. */
  readonly keys: readonly string[]
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Every format that the capability manifests call supported. */
export function stableFormats(): Stable[] {
  const read = (name: string) =>
    fields(JSON.parse(readFileSync(join(repository, 'capabilities', name), 'utf8')))
  const main = read('manifest.json')
  const codecs = list(main.codecs)
    .map(fields)
    .filter((codec) => fields(codec.read).status === 'supported')
  const found = [
    ...codecs.map(({ id, name, packageFormat }) => ({
      name: String(name),
      keys: [`codecs/${packageFormat ?? id}`, String(id)],
    })),
    ...list(main.scientificReaders)
      .map(fields)
      .map(({ id, format }) => ({
        name: String(format),
        keys: [String(id).replace('purejsimage/', '')],
      })),
    ...list(read('geo-manifest.json').formats)
      .map(fields)
      .map(({ id, name }) => ({ name: String(name), keys: [`geo/${id}`] })),
  ]
  // A photo and a measurement in one format are read by one decoder.
  const joined = new Map<string, Set<string>>()
  for (const { name, keys } of found) {
    const plain = name.replace(/ \/ JP2$/, '')
    joined.set(plain, new Set([...(joined.get(plain) ?? []), ...keys]))
  }
  return [...joined].map(([name, keys]) => ({ name, keys: [...keys] }))
}

export function render(
  state: State,
  reasons: readonly Reason[],
  news: readonly News[],
  took: string,
): string {
  const files = Object.entries(state.files).flatMap(([path, { result }]) =>
    result ? [{ path, result, status: withReason(path, result, reasons) }] : [],
  )
  const lines = ['# Comparison with other readers', '', took, '']
  const order = (item: News) =>
    isBad(item) ? 0 : item.now === 'refused by us' ? 1 : item.now === 'equal' ? 3 : 2
  const grouped = Map.groupBy(
    [...news].sort((a, b) => order(a) - order(b)),
    ({ before, now }) => (before ? `${before} → ${now}` : `new file: ${now}`),
  )
  lines.push('## News', '')
  if (!news.length) lines.push('Nothing new.', '')
  for (const [name, items] of grouped) {
    lines.push(`### ${name} (${items.length})`, '')
    const plain = items.every(
      ({ now, before }) =>
        !before &&
        (now === 'equal' ||
          now === 'refused by both' ||
          now === 'no second reader' ||
          now === 'different, known reason'),
    )
    if (plain) continue
    for (const { path, result } of items.slice(0, 100))
      lines.push(`- \`${path}\` ${cell(describe(result))}`)
    if (items.length > 100) lines.push(`- and ${items.length - 100} more`)
    lines.push('')
  }
  lines.push(
    '## All files',
    '',
    `| Format | ${statuses.join(' | ')} |`,
    `| --- | ${statuses.map(() => '---:').join(' | ')} |`,
  )
  const byFormat = Map.groupBy(files, ({ result }) => result.format)
  for (const [format, items] of [...byFormat].sort(([a], [b]) => (a < b ? -1 : 1)))
    lines.push(
      `| ${format} | ${statuses.map((status) => items.filter((item) => item.status === status).length || '').join(' | ')} |`,
    )
  lines.push(
    `| All | ${statuses.map((status) => files.filter((item) => item.status === status).length).join(' | ')} |`,
    '',
  )
  const open = files.filter(({ status }) => status === 'different')
  if (open.length) {
    lines.push(`## Differences without a reason (${open.length})`, '')
    for (const { path, result } of open) lines.push(`- \`${path}\` ${cell(describe(result))}`)
    lines.push('')
  }
  const refused = files.filter(
    ({ path, result, status }) => status === 'refused by us' && !reasonFor(path, result, reasons),
  )
  if (refused.length) {
    lines.push(`## Refused by us without a reason (${refused.length})`, '')
    for (const { path, result } of refused) lines.push(`- \`${path}\` ${cell(describe(result))}`)
    lines.push('')
  }
  const used = reasons
    .map((reason) => ({
      reason,
      count: files.filter(({ path, result }) => reasonFor(path, result, reasons) === reason).length,
    }))
    .filter(({ count }) => count)
  if (used.length) {
    lines.push('## Known reasons', '', '| Files | Why | Right |', '| ---: | --- | --- |')
    for (const { reason, count } of used)
      lines.push(`| ${count} | ${cell(reason.why)} | ${reason.right} |`)
    lines.push('')
  }
  lines.push('## Sources of each supported format', '')
  lines.push(
    'A source is a camera, instrument or program. Files that do not name one count once for each collection.',
    '',
  )
  lines.push('| Format | Compared files | Sources |', '| --- | ---: | ---: |')
  const few: string[] = []
  for (const { name, keys } of stableFormats()) {
    const compared = files.filter(
      ({ result, status }) =>
        (keys.includes(result.format) || keys.includes(result.ourReader ?? '')) &&
        (status === 'equal' || status.startsWith('different')),
    )
    const sources = new Set(compared.map(({ result }) => result.source)).size
    if (sources < 3) few.push(`${name} (${sources})`)
    else lines.push(`| ${name} | ${compared.length} | ${sources} |`)
  }
  lines.push('', `Fewer than three sources (${few.length}): ${few.join(', ')}.`, '')
  return lines.join('\n')
}

// ---- the run -------------------------------------------------------------------------------------------------

/** Hash of the code of a built package, so that a new build is compared again. */
async function buildHash(root: string): Promise<string> {
  const hash = createHash('sha256')
  for (const file of await everyFile(join(root, 'dist')))
    if (/\.(js|wasm)$/.test(file)) hash.update(readFileSync(file))
  return hash.digest('hex').slice(0, 16)
}

function save(path: string, state: State) {
  writeFileSync(`${path}.new`, JSON.stringify(state))
  renameSync(`${path}.new`, path)
}

function sourcesOf(catalog: string | undefined): (path: string) => string {
  const known = new Map<string, string>()
  if (catalog)
    for (const line of readFileSync(catalog, 'utf8').trim().split('\n')) {
      const item = fields(JSON.parse(line))
      known.set(String(item.id), String(fields(item.provenance).sourceId))
    }
  return (path) => {
    const [folder, ...rest] = path.split('/')
    return (
      known.get(rest.slice(0, 3).join('/')) ??
      (rest.length > 1 ? `${folder}/${rest[0]}` : String(folder))
    )
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      state: { type: 'string' },
      report: { type: 'string' },
      package: { type: 'string', default: repository },
      python: { type: 'string', default: 'python3' },
      catalog: { type: 'string' },
      jobs: { type: 'string', default: '4' },
      seconds: { type: 'string', default: '60' },
      memory: { type: 'string', default: '3000' },
      for: { type: 'string' },
      only: { type: 'string' },
    },
  })
  if (!values.state || !values.report || !positionals.length) {
    console.error(usage)
    return 2
  }
  const started = performance.now()
  const root = resolve(values.package)
  const reasons: Reasons = JSON.parse(readFileSync(join(here, 'reasons.json'), 'utf8'))
  const state: State = existsSync(values.state)
    ? JSON.parse(readFileSync(values.state, 'utf8'))
    : { files: {} }
  const sourceOf = sourcesOf(values.catalog)
  const otherVersions: Record<string, string> = JSON.parse(
    execFileSync(values.python, ['-I', join(here, 'other.py'), '--versions'], {
      encoding: 'utf8',
      cwd: '/',
    }),
  )
  const version = String(
    fields(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).version,
  )
  const versions = {
    purejsimage: `${version} ${await buildHash(root)}`,
    node: process.version,
    ...otherVersions,
  }
  const tool = createHash('sha256').update(JSON.stringify(reasons.limits))
  for (const file of ['ours.ts', 'other.py', 'compare.ts'])
    tool.update(readFileSync(join(here, file)))
  const key = createHash('sha256')
    .update(JSON.stringify(versions))
    .update(tool.digest())
    .digest('hex')
    .slice(0, 16)
  state.versions = versions

  const only = values.only ? new RegExp(values.only) : undefined
  const waiting: { name: string; path: string }[] = []
  const present = new Set<string>()
  for (const folder of positionals.map((path) => resolve(path)))
    for await (const path of filesOf(folder)) {
      const name = join(basename(folder), relative(folder, path))
      present.add(name)
      if (only && !only.test(name)) continue
      const before = state.files[name]
      const entry = await identify(path, before)
      state.files[name] = entry
      if (only || entry.key !== key) waiting.push({ name, path })
    }
  if (!only)
    for (const name of Object.keys(state.files)) if (!present.has(name)) delete state.files[name]
  const total = waiting.length
  save(values.state, state)

  const limits = { seconds: Number(values.seconds), memory: Number(values.memory) }
  const stop = values.for ? started + Number(values.for) * 1000 : Infinity
  let halted = false
  process.once('SIGINT', () => {
    halted = true
  })
  let done = 0
  let saved = performance.now()
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'readers-'))
  const worker = async (number: number) => {
    const sides: Sides = {
      dump: join(scratch, String(number)),
      other: new Side([values.python, '-I', join(here, 'other.py')], limits),
      ours: new Side(
        [process.execPath, '--max-old-space-size=1024', join(here, 'ours.ts'), root],
        limits,
      ),
    }
    while (!halted && performance.now() < stop) {
      const next = waiting.shift()
      if (!next) break
      let result = await judge(next.path, sides, reasons.limits)
      if (
        result.status !== 'equal' &&
        result.status !== 'no second reader' &&
        result.status !== 'took too long'
      ) {
        // A file before this one can have damaged the process. Ask new ones.
        sides.other.stop()
        sides.ours.stop()
        result = await judge(next.path, sides, reasons.limits)
      }
      const entry = state.files[next.name]
      if (!entry) continue
      if (result.source === 'unknown') result = { ...result, source: sourceOf(next.name) }
      if (entry.was === undefined) entry.was = entry.result ?? null
      entry.result = result
      entry.key = key
      done++
      if (process.stderr.isTTY) process.stderr.write(`\r${done} of ${total} files`)
      if (performance.now() - saved > 10_000) {
        saved = performance.now()
        if (values.state) save(values.state, state)
      }
    }
    sides.other.stop()
    sides.ours.stop()
  }
  await Promise.all(Array.from({ length: Number(values.jobs) }, (_, number) => worker(number)))
  rmSync(scratch, { recursive: true, force: true })
  if (process.stderr.isTTY) process.stderr.write('\n')

  const news = newsOf(state, reasons.reasons)
  const seconds = Math.round((performance.now() - started) / 100) / 10
  const rest = waiting.length ? ` ${waiting.length} files are left for the next run.` : ''
  const took = `${done} files compared in ${seconds} s.${rest} PureJsImage ${versions.purejsimage}, Node.js ${process.version}, ${Object.entries(
    otherVersions,
  )
    .map(([name, value]) => `${name} ${value}`)
    .join(', ')}.`
  mkdirSync(dirname(resolve(values.report)), { recursive: true })
  writeFileSync(values.report, render(state, reasons.reasons, news, took))
  // A run that was stopped keeps its news for the next report as well.
  if (!waiting.length && !only) for (const entry of Object.values(state.files)) delete entry.was
  save(values.state, state)
  const bad = news.filter(isBad)
  const counts = Map.groupBy(news, ({ now }) => now)
  console.log(
    news.length
      ? [...counts].map(([status, items]) => `${items.length} newly ${status}`).join(', ')
      : 'Nothing new.',
    `${done} files in ${seconds} s.${rest}`,
  )
  return bad.length ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main()
