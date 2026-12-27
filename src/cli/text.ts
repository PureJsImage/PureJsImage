import type { CommandFiles } from '../command/types.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { escaped } from '../escaped.ts'
import { maximumDepth, maximumFiles } from '../inspect/collection.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { emptyPlaces } from '../pdf-pages/paint-order.ts'
import {
  type Batch,
  readMany,
  selection,
  type TextFile,
  type TextOptions,
  type TextPage,
} from '../pdf-pages/read-many.ts'
import { commandArguments, onceEach } from './arguments.ts'
import { checkAgain, checkName, type SheetFile, saveSheets } from './check.ts'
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
    check: string,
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
    check: checkName(values.check),
    hint: () => checkAgain('text', args),
    options,
    json: !!values.json || /\.jsonl$/iu.test(output ?? ''),
    output,
    one: page !== undefined,
    again: tokens
      .flatMap((t) =>
        t.kind === 'option' &&
        t.value !== undefined &&
        ['words', 'hidden-words', 'fonts', 'limits'].includes(t.name)
          ? [` --${t.name} ${quoted(t.value)}`]
          : [],
      )
      .join(''),
  }
}

const safe = (s: string) => s.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '�')
/** A page can print the characters of our marks. A backslash before them tells that. */
const ownMark = /^\\*(?:~~|\[(?:hidden|\?|no|)$|\[x\])/u
function plain({ file, page, lines, doubts }: TextPage, title: boolean) {
  let i = 0
  const marked = (value: string, line: number, word: number) => {
    const mark = doubts[i]
    if (mark?.line !== line || mark.word !== word) return value
    i++
    return mark.kind === 'crossed'
      ? `~~${value}~~`
      : mark.kind === 'hidden'
        ? `[hidden ${value}]`
        : `[? ${value}]`
  }
  const text = lines
    .map((line, l) => {
      const words = line.map(([word], w) => {
        const isOurs = ownMark.test(word) || (!w && /^\\*===$/u.test(word))
        const read = safe(word)
          .replace(/[☐☑☒]/gu, (sign) => ` ${sign === '☐' ? '[ ]' : '[x]'} `)
          .trim()
        return marked(isOurs ? `\\${read}` : read, l, w)
      })
      for (const at of emptyPlaces.get(line)?.toReversed() ?? []) words.splice(at, 0, '[no text]')
      return words.join(' ')
    })
    .join('\n')
  return title ? `=== ${safe(file)} p. ${page}${text ? `\n${text}` : ''}` : text
}

class Files {
  private readonly names: string[] = []
  private last: string | undefined
  count = 0
  add(file: string, limit: number) {
    if (file === this.last) return
    this.last = file
    this.count++
    if (this.names.length < limit && this.names.join(', ').length + file.length <= 600)
      this.names.push(safe(file))
  }
  list() {
    if (!this.names.length) return `${this.count} files`
    const more = this.count - this.names.length
    return this.names.join(', ') + (more ? ` and ${more} more` : '')
  }
}

function command(file: string, pages: string, flags: string) {
  const name = quoted(safe(file))
  const range = `--pages ${pages}${flags}`
  return `npx purejsimage text ${file.startsWith('-') ? `${range} -- ${name}` : `${name} ${range}`}`
}

/** Keep gaps by file and page, even when the summary of other warnings is full. */
class Notes {
  private readonly marked = new Files()
  private readonly uncertain = new Files()
  private words = 0
  private readonly messages = new Map<string, Files>()
  private omitted = false
  private gap: { file: string; note: string; ranges: [number, number][]; scan: boolean } | undefined
  readonly write: (line: string) => void
  constructor(write: (line: string) => void) {
    this.write = write
  }
  private gaps() {
    if (!this.gap) return
    const { file, note, ranges, scan } = this.gap
    const pages = ranges.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(',')
    const next = scan ? ` Run ${command(file, pages, ' --words tesseract')}` : ''
    this.write(`${safe(file)} p. ${pages}  ${note}${next}`)
    this.gap = undefined
  }
  add({ file, page, doubts, lines, notes, readBy, blank, unreadPicture }: TextPage, scan: boolean) {
    for (const doubt of doubts) {
      if (doubt.kind === 'unsure') {
        this.words++
        this.uncertain.add(file, 0)
      } else this.marked.add(file, 10)
    }
    const isGap = !lines.length || unreadPicture
    if (isGap) {
      const note = blank
        ? 'The page looks blank. Check the picture.'
        : (notes[0] ?? 'No words read. Check the picture.')
      if (this.gap?.file !== file || this.gap.note !== note) {
        this.gaps()
        this.gap = { file, note, ranges: [], scan: scan && !readBy && !blank }
      }
      const last = this.gap.ranges.at(-1)
      if (last && last[1] === page - 1) last[1] = page
      else this.gap.ranges.push([page, page])
    }
    for (const message of notes) {
      if (
        (isGap && message === notes[0]) ||
        /^(Possibly hidden or covered|Possibly crossed out|Uncertain reading) \(/u.test(message)
      )
        continue
      if (message.startsWith('Skipped page')) {
        this.write(message)
        continue
      }
      let files = this.messages.get(message)
      if (!files) {
        if (this.messages.size >= 16) {
          this.omitted = true
          continue
        }
        files = new Files()
        this.messages.set(message, files)
      }
      files.add(file, 3)
    }
  }
  flush(again?: () => string) {
    this.gaps()
    let left = 1150
    const summary = (line: string) => {
      const size = escaped(JSON.stringify(line)).length + 1
      if (size > left) this.omitted = true
      else {
        left -= size
        this.write(line)
      }
    }
    if (again && (this.marked.count || this.words)) this.write(again())
    if (again && this.marked.count)
      summary(`Check ~~crossed out~~ and [hidden words] in the pictures of ${this.marked.list()}.`)
    if (again && this.words) {
      const count = this.uncertain.count
      summary(
        `[? word] marks uncertain readings. Check ${this.words} word${this.words === 1 ? '' : 's'} in ${count} file${count === 1 ? '' : 's'}.`,
      )
    }
    for (const [message, files] of this.messages) summary(`${files.list()}  ${message}`)
    if (this.omitted)
      this.write('More warnings were left out. Use --json for every note with its file and page.')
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
  write: (files: SheetFile[]) => Promise<void>,
  shell = false,
) {
  const { one, options, json, output } = settings
  let pages = 0,
    failures = 0
  const notes = new Notes(note)
  const plan = settings.check
    ? new (await import('../cite/check-places.ts')).CheckPlaces()
    : undefined
  const sources = new WeakMap<TextPage, TextFile>()
  const scan = !options.words && scanHint.includes('--words tesseract')
  const remaining = (file: string, pages: string) =>
    `Skipped ${pages.includes('-') ? 'pages' : 'page'} ${pages}. Run ${command(settings.paths[0] ?? file, pages, settings.again)}`
  for await (const result of readMany(files, options, {
    ...batch,
    remaining,
    ...(plan && { sources }),
  })) {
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
    if (plan) {
      const source = sources.get(result)
      if (!source) throw invalidInput('Read the file again to check the picture.')
      plan.text(source, result)
    }
    pages++
    const { file, page } = result
    result.notes.splice(
      0,
      result.notes.length,
      ...result.notes.map((n) =>
        n
          .replace(/^No text in this area\.[^.]*\./u, `No stored words. ${scanHint}`)
          .replace(/, which a function in "words" can read\.$/u, `. ${scanHint}`),
      ),
    )
    if (!json || output) notes.add(result, scan)
    if (json && scan && (!result.lines.length || result.unreadPicture))
      result.notes.push(`Run ${command(file, String(page), ' --words tesseract')}`)
    const text = json
      ? escaped(JSON.stringify(result))
      : plain(result, (!one || !batch.short) && file !== '-')
    if (text) await emit(text)
  }
  if (settings.check && plan)
    note(
      await saveSheets(
        settings.check,
        plan,
        options,
        write,
        'Choose fewer files or use --pages 2-5.',
      ),
    )
  notes.flush(plan ? undefined : settings.hint)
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
    async (files) => {
      for (const { path } of files)
        if ((await host.present(path)) !== 'nothing')
          throw invalidInput(`Choose a new name for ${path}.`)
      for (const { path, data } of files) await host.write(path, data, false, signal)
    },
    true,
  )
  const text = chunks.join('\n')
  if (output) {
    await host.write(output, new TextEncoder().encode(text ? `${text}\n` : ''), false, signal)
    return { text: `${pages} pages written. ${failures} errors.`, notes, failures }
  }
  return { text, notes, failures }
}
