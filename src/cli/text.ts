import type { CommandFiles } from '../command/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { escaped } from '../escaped.ts'
import { maximumDepth, maximumFiles } from '../inspect/collection.ts'
import {
  type Batch,
  readMany,
  selection,
  type TextFile,
  type TextOptions,
  type TextPage,
} from '../pdf-pages/read-many.ts'
import { commandArguments, onceEach } from './arguments.ts'
import type { CommandHost } from './host.ts'

const string = { type: 'string' } as const
export async function textOptions<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
) {
  const {
    values,
    positionals: paths,
    tokens,
  } = commandArguments('text', args, {
    page: string,
    pages: string,
    fonts: string,
    words: string,
    'hidden-words': string,
    limits: string,
    output: string,
    json: { type: 'boolean' },
  })
  onceEach(tokens)
  if (!paths.length)
    throw invalidInput('Use purejsimage text FOLDER or purejsimage text FILE --pages all.')
  const { page, pages, output } = values
  if (page !== undefined && (pages !== undefined || !/^[1-9]\d*$/u.test(page)))
    throw invalidInput('Use --page N from 1 or --pages 2-9.')
  if (
    output !== undefined &&
    (!/\.(txt|jsonl)$/iu.test(output) || (values.json && !/\.jsonl$/iu.test(output)))
  )
    throw invalidInput('Use --output NEW.txt or --output NEW.jsonl for JSON lines.')
  selection(page ?? pages)
  const limits = await host.limits(values.limits, signal)
  const options: TextOptions = {
    signal,
    ...(limits && { limits }),
    ...(await host.fonts(values.fonts)),
    ...(await host.words(values.words, values['hidden-words'])),
    ...(page !== undefined || pages !== undefined ? { pages: page ?? pages } : {}),
  }
  return {
    paths,
    options,
    json: !!values.json || /\.jsonl$/iu.test(output ?? ''),
    output,
    one: page !== undefined,
  }
}

const safe = (s: string) => s.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '�')
function plain({ file, page, lines, doubts }: TextPage, title: boolean) {
  let i = 0
  const text = lines
    .map((line, l) =>
      line
        .map(([word], w) => {
          const mark = doubts[i]
          const value = safe(word)
          if (mark?.line !== l || mark.word !== w) return value
          i++
          return mark.kind === 'crossed'
            ? `~~${value}~~`
            : mark.kind === 'hidden'
              ? `[hidden ${value}]`
              : `[? ${value}]`
        })
        .join(' '),
    )
    .join('\n')
  return title ? `=== ${safe(file)} p. ${page}${text ? `\n${text}` : ''}` : text
}

/** One line per warning with all its files and pages. Bound the list for large folders. */
class Notes {
  private readonly runs = new Map<string, { file: string; from: number; to: number }[]>()
  private count = 0
  readonly write: (line: string) => void
  constructor(write: (line: string) => void) {
    this.write = write
  }
  add(file: string, page: number, note: string) {
    if (this.runs.size >= 256 || this.count >= 4096) this.flush()
    const ranges = this.runs.get(note) ?? []
    const last = ranges.at(-1)
    if (last?.file === file && last.to + 1 === page) last.to = page
    else if (last?.file !== file || last.to !== page) {
      ranges.push({ file, from: page, to: page })
      this.count++
    }
    this.runs.set(note, ranges)
  }
  flush() {
    for (const [note, ranges] of this.runs) {
      const pages = ranges
        .map(({ file, from, to }, i) => {
          const at = ranges[i - 1]?.file === file ? ',' : `${i ? ', ' : ''}${file} p. `
          return at + (from === to ? String(from) : `${from}-${to}`)
        })
        .join('')
      this.write(`${pages}  ${note}`)
    }
    this.runs.clear()
    this.count = 0
  }
}

type Settings = Awaited<ReturnType<typeof textOptions>>
export async function printText(
  files: AsyncIterable<TextFile>,
  settings: Settings,
  batch: Batch,
  scanHint: string,
  emit: (text: string) => Promise<void>,
  note: (text: string) => void,
  shell = false,
) {
  const { one, options, json, output } = settings
  let pages = 0,
    failures = 0
  const notes = new Notes(note)
  for await (const result of readMany(files, options, batch)) {
    if ('error' in result) {
      failures++
      if (shell && result.code === 'WORDS_FAILED' && batch.short)
        throw new ImageError(result.code, result.error)
      const error = result.error.replace('Pass "words" or use --words tesseract.', scanHint)
      if (
        batch.short &&
        !result.page &&
        !output &&
        !json &&
        !options.words &&
        error.startsWith('This picture needs')
      )
        throw invalidInput(result.error)
      if (json) await emit(escaped(JSON.stringify({ ...result, error })))
      if (!json || output)
        note(`${result.file + (result.page ? ` p. ${result.page}` : '')}  ${error}`)
      continue
    }
    pages++
    const { file, page } = result
    result.notes.splice(
      0,
      result.notes.length,
      ...result.notes.map((n) =>
        n.replace(/^No text in this area\.[^.]*\./u, `No stored words. ${scanHint}`),
      ),
    )
    if (!json || output) for (const message of result.notes) notes.add(file, page, message)
    const text = json
      ? escaped(JSON.stringify(result))
      : plain(result, (!one || !batch.short) && file !== '-')
    if (text) await emit(text)
  }
  notes.flush()
  return { pages, failures }
}

/** A shell lists one folder at a time. Keep the same depth and file bounds as on disk. */
async function shellPaths(files: CommandFiles | undefined, paths: string[], signal: AbortSignal) {
  if (!files) return paths
  const result: string[] = []
  let visited = 0
  async function walk(path: string, depth: number) {
    signal.throwIfAborted()
    if (++visited > 2 * maximumFiles || depth > maximumDepth || result.length >= maximumFiles)
      throw limitExceeded('Select fewer files or a shallower folder.')
    if (path === '-' || !(await files?.stat(path).catch(() => undefined))?.folder) {
      result.push(path)
      return
    }
    const names = await files?.list(path).catch(() => undefined)
    if (!names?.length) {
      result.push(path)
      return
    }
    if (names.length > 2 * maximumFiles) throw limitExceeded('Select fewer files.')
    for (const name of [...names].sort()) {
      if (!name || name === '.' || name === '..' || /[\\/\p{Cc}]/u.test(name))
        throw invalidInput('Choose files with simple names.')
      await walk(path + (path.endsWith('/') ? '' : '/') + name, depth + 1)
    }
  }
  for (const path of paths) await walk(path, 0)
  return result
}

/** In a virtual shell the host supplies the files and the word reader. */
export async function pageText<File>(
  host: CommandHost<File>,
  args: readonly string[],
  signal: AbortSignal,
  shell?: CommandFiles,
) {
  const settings = await textOptions(host, args, signal)
  const { paths, output, options } = settings
  if (output && (await host.present(output)) !== 'nothing')
    throw invalidInput('The output exists already. Choose a new file.')
  const expanded = await shellPaths(shell, paths, signal)
  async function* files() {
    for (const path of expanded)
      yield {
        name: path,
        async open() {
          const file = await host.open(path, signal)
          const { input } = await host.viewed(file).resolve(options)
          if ('openSession' in input) throw invalidInput('Choose a file.')
          return input
        },
      }
  }
  let size = 0
  const chunks: string[] = [],
    notes: string[] = []
  const { pages, failures } = await printText(
    files(),
    settings,
    { short: paths.length === 1 && expanded[0] === paths[0] },
    host.scanHint,
    async (text) => {
      size += text.length + 1
      if (size > 32 * 1024 * 1024)
        throw limitExceeded('Choose fewer files or pages for this shell.')
      chunks.push(text)
    },
    (note) => notes.push(note),
    true,
  )
  const text = chunks.join('\n')
  if (output) {
    await host.write(output, new TextEncoder().encode(text ? `${text}\n` : ''), false, signal)
    return { text: `${pages} pages written. ${failures} errors.`, notes, failures }
  }
  return { text, notes, failures }
}
