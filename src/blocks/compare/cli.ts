import { extname, resolve } from 'node:path'
import { commandArguments, onceEach } from '../../cli/arguments.ts'
import { writeFiles } from '../../cli/files.ts'
import { invalidInput } from '../../errors.ts'
import { commandInput, selectionOptions } from '../../inspect/cli.ts'
import { nodeFormats } from '../../inspect/node-formats.ts'
import { fileInfo } from '../../inspect/node-input.ts'
import { checkProgram } from '../check.ts'
import { runTogether, type Want } from '../session.ts'
import { Table } from '../table.ts'

const string = { type: 'string' } as const
const options = {
  output: string,
  reader: string,
  limits: string,
  fonts: string,
  page: string,
  dataset: string,
  axes: string,
  at: { type: 'string', multiple: true },
  channel: string,
  frame: string,
  level: string,
  region: string,
  align: string,
  tolerance: string,
  sheet: string,
  pictures: string,
  words: string,
  'hidden-words': string,
  all: { type: 'boolean' },
} as const

/** The report names parameters of the block, and the command has a first and a second picture. */
const asFlags = (text: string) =>
  text
    .replaceAll('look({ sheet: true })', '--sheet NEW.png')
    .replaceAll('Set tolerance to 0', 'Use --tolerance 0')
    .replaceAll(/This picture(?= is| has)/gu, 'The second picture')
    .replaceAll('than "with"', 'than the first')
    .replaceAll('of this picture', 'of the second picture')
    .replaceAll('The picture "with"', 'The first picture')

/** The place of the whole picture, which the first row gives. Each change has its own numbers. */
const once = new Set(
  'similarity shiftX shiftY turn scale mirrored variant same inside noise'.split(' '),
)

/** A new PNG file, or a clear error before any work is done. */
async function checkPicture(flag: string, path: string | undefined) {
  if (path === undefined) return
  if (extname(path).toLowerCase() !== '.png' || path.length > 1024)
    throw invalidInput(`Choose a short new .png name for ${flag}.`)
  if (await fileInfo(path))
    throw invalidInput(`The output file exists already. Choose a new name for ${flag} "${path}".`)
}

/** Two folders or two PDF files are two versions with many pictures. */
async function versions(before: string, after: string, page: boolean) {
  const { isFolder } = await import('../many/folder.ts')
  const folders = [await isFolder(before), await isFolder(after)]
  if (folders[0] !== folders[1])
    throw invalidInput('Compare two folders, two PDF files or two pictures.')
  if (folders[0]) return true
  if (page || [before, after].some((path) => /^https?:/iu.test(path))) return false
  const { FileSource } = await import('../../node-source.ts')
  const { isPdf } = await import('../../changes/input.ts')
  for (const path of [before, after]) {
    const info = await fileInfo(path)
    if (!info?.isFile() || !(await isPdf(await FileSource.open(path)))) return false
  }
  return true
}

/** `purejsimage compare BEFORE AFTER [--output NEW.png] [--sheet NEW.png]`. Images that differ are not an error. */
export async function compareCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments('compare', args, options)
  onceEach(tokens)
  const [before, after, ...more] = positionals
  if (!before || !after || more.length)
    throw invalidInput('Use purejsimage compare BEFORE AFTER [--output NEW.png] [--sheet NEW.png].')
  const { output, sheet, align, tolerance, pictures: folder, all, ...rest } = values
  const { words, 'hidden-words': hiddenWords, ...flags } = rest
  if (await versions(before, after, flags.page !== undefined || flags.dataset !== undefined)) {
    const other = tokens.find(
      (token) =>
        token.kind === 'option' &&
        !['sheet', 'pictures', 'all', 'words', 'hidden-words'].includes(token.name),
    )
    if (other?.kind === 'option')
      throw invalidInput(
        `Leave out --${other.name}. Two folders or PDF files take --sheet NEW.png, --pictures FOLDER and --all, and PDF files --words tesseract. For one page of each PDF add --page N.`,
      )
    const { versionsCommand } = await import('../../changes/cli.ts')
    const reading = { words, hiddenWords }
    return versionsCommand(before, after, { sheet, pictures: folder, all, ...reading }, signal)
  }
  if (words !== undefined || hiddenWords !== undefined)
    throw invalidInput('Use --words with two whole PDF files. It reads the words of their scans.')
  if (folder !== undefined || all)
    throw invalidInput('Use --pictures and --all with two folders or two PDF files.')
  if (align !== undefined && align !== 'auto') throw invalidInput('Use --align auto.')
  if (tolerance !== undefined && !/^\d+(?:\.\d+)?$/u.test(tolerance))
    throw invalidInput('Use a number from 0 for --tolerance.')
  await checkPicture('--output', output)
  await checkPicture('--sheet', sheet)
  if (output !== undefined && sheet !== undefined && resolve(output) === resolve(sheet))
    throw invalidInput('Choose two names for --output and --sheet.')
  const select = await selectionOptions(flags, signal)
  const { commandPage } = await import('../../cli/pdf.ts')
  const { nodeInput } = await import('../../view/node.ts')
  async function input(path: string) {
    const file = commandInput(path)
    const page = await commandPage(file, select, values.fonts)
    const { page: _page, reader: _reader, ...rest } = select
    return { resolve: nodeInput(page?.drawn ?? file).resolve, select: page ? rest : select }
  }
  const [old, next] = [await input(before), await input(after)]
  const { pairVerdict } = await import('../../changes/cli.ts')
  const { resized, ...verdict } = await pairVerdict(
    () => old.resolve(old.select),
    () => next.resolve(next.select),
  )
  const fit = align ?? (resized ? 'auto' : undefined)
  const steps = checkProgram([
    {
      compare: {
        with: { open: { file: 'before' } },
        ...(fit ? { align: fit } : {}),
        ...(tolerance === undefined ? {} : { tolerance: Number(tolerance) }),
      },
    },
  ])
  const inputs = new Map([['before', old]])
  const pictures = [
    ...(output ? [{ path: output, want: { kind: 'file' } as const }] : []),
    ...(sheet ? [{ path: sheet, want: { kind: 'look', sheet: true } as const }] : []),
  ]
  const wants: Want[] = [{ kind: 'table' }, ...pictures.map(({ want }) => want)]
  const { answers } = await runTogether(
    { ...next, platform: async () => nodeFormats },
    wants.map((want) => ({ steps, inputs, want })),
    { signal },
  )
  const [numbers, ...made] = answers.map((answer) => {
    if (answer.status === 'rejected') throw answer.reason
    return answer.value
  })
  if (!(numbers?.value instanceof Table)) throw invalidInput('The comparison gave no numbers.')
  const [whole, ...changes] = numbers.value.rows()
  await writeFiles(
    made.flatMap(({ value }, i) => {
      const path = pictures[i]?.path
      return path && 'bytes' in value && value.bytes ? [{ path, data: value.bytes }] : []
    }),
    signal,
  )
  return {
    schemaVersion: 1,
    ...(whole?.different === 0 ? { verdict: 'same' } : verdict),
    ...whole,
    ...(changes.length
      ? {
          changes: changes.map((change) =>
            Object.fromEntries(Object.entries(change).filter(([name]) => !once.has(name))),
          ),
        }
      : {}),
    notes: [
      ...(verdict.verdict === 'same' && changes.length
        ? [
            'Both show the same picture. The places in "changes" differ by light, scaling or compression.',
          ]
        : []),
      ...numbers.notes.map(asFlags),
    ],
    report: asFlags(
      sheet ? numbers.report.replace(/\n[^\n]*sheet: true[^\n]*/u, '') : numbers.report,
    ),
    ...(output ? { output } : {}),
    ...(sheet ? { sheet } : {}),
  }
}
