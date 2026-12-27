import { mkdir, readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import type { TableRow, TablesAnswer } from '../cite/table-types.ts'
import { noPdf, openTables } from '../cite/tables.ts'
import { sourcesOf } from '../collect/disk.ts'
import { reasonOf } from '../collect/file.ts'
import { reasons } from '../collect/folder.ts'
import { ImageError, invalidInput } from '../errors.ts'
import { isHttpInput } from '../inspect/cli.ts'
import { indexArgument } from '../inspect/flags.ts'
import { writeNewFiles } from '../inspect/output.ts'
import { commandArguments, onceEach } from './arguments.ts'
import { checkAgain, checkName, saveSheets } from './check.ts'
import { escaped } from './escaped.ts'
import { nodeHost } from './node-host.ts'
import { NotesOnce } from './notes-once.ts'
import { CsvTable } from './table-csv.ts'
import { doubtsIn, oneLine, tableText } from './table-text.ts'

const string = { type: 'string' } as const
const flags = {
  page: string,
  names: { type: 'string', multiple: true },
  'max-names': string,
  all: { type: 'boolean' },
  row: { type: 'string', multiple: true },
  heading: { type: 'string', multiple: true },
  csv: { type: 'boolean' },
  json: { type: 'boolean' },
  output: string,
  pictures: string,
  check: string,
  'max-tokens': string,
  for: string,
  'max-cells': string,
  words: string,
  'hidden-words': string,
  fonts: string,
  limits: string,
  overwrite: { type: 'boolean' },
} as const
/** Cells that are printed when nothing else is asked for. */
const printed = 2000
const mostPictures = 500
/** Cells of all files together. They are in memory until the last file is read. */
const mostCells = 2_000_000

/** The library names its options. */
const asFlags = (message: string) =>
  message
    .replaceAll('"maxCells"', '--max-cells')
    .replaceAll('"hiddenWords"', '--hidden-words')
    .replace(/, or set "words" to read it\./gu, `. ${nodeHost.scanHint}`)
    .replace(/"(page|row|heading|words|limits)"/gu, '--$1')

type Form = 'text' | 'csv' | 'json'

/** What to print or write, from the flags, the name of the output and the number of files. */
function formOf(csv: boolean, json: boolean, output: string | undefined, isMany: boolean): Form {
  if (csv && json) throw invalidInput('Choose --csv or --json.')
  const ending = /\.(csv|json|txt|md)$/iu.exec(output ?? '')?.[1]?.toLowerCase()
  const asked = csv ? 'csv' : json ? 'json' : undefined
  const named = ending === 'csv' || ending === 'json' ? ending : ending ? 'text' : undefined
  if (asked && named && asked !== named)
    throw invalidInput(`--output ends with .${ending}, and --${asked} writes another format.`)
  if (output !== undefined && !asked && !named)
    throw invalidInput('Give --output a name that ends with .csv or .json.')
  return asked ?? named ?? (isMany ? 'csv' : 'text')
}

interface Read {
  readonly file: string
  readonly answer?: TablesAnswer
  readonly failed?: string
}

/** The files to read. A folder can hold others, and they are only counted. */
async function filesOf(inputs: readonly string[], output: string | undefined, signal: AbortSignal) {
  const [first = ''] = inputs
  const isFolder = async (path: string) =>
    !isHttpInput(path) && !!(await stat(path).catch(() => undefined))?.isDirectory()
  const isMany = inputs.length > 1 || (await isFolder(first))
  if (!isMany)
    return {
      isMany,
      files: [{ name: nodeHost.nameOf(first), path: first }],
      skipped: [],
      others: 0,
    }
  if (inputs.some(isHttpInput)) throw invalidInput('Give one URL, or files and folders.')
  const { files, skipped } = await sourcesOf(inputs, output ?? '', { signal })
  const pdfs = files.filter(({ name }) => /\.pdf$/iu.test(name) || inputs.length === files.length)
  if (!pdfs.length) throw invalidInput('There is no PDF file in this folder.')
  return { isMany, files: pdfs, skipped, others: files.length - pdfs.length }
}

/** `purejsimage tables FILE|FOLDER`. */
export async function tablesCommand(args: readonly string[], signal: AbortSignal) {
  const end = args.indexOf('--')
  const input = args.map((arg, i) =>
    arg === '--names' &&
    (end < 0 || i < end) &&
    (i + 1 === args.length || args[i + 1]?.startsWith('--'))
      ? '--names='
      : arg,
  )
  const { positionals, values, tokens } = commandArguments('tables', input, flags)
  const given = onceEach(tokens, ['row', 'heading', 'names'])
  if (!positionals.length)
    throw invalidInput('Use purejsimage tables FILE, or purejsimage tables FOLDER --csv.')
  if (values.names) {
    const allowed = [
      'all',
      'output',
      'limits',
      'words',
      'hidden-words',
      'json',
      'max-cells',
      'max-names',
    ]
    const wrong =
      [...given].find((key) => !allowed.includes(key)) ??
      (values.heading ? 'heading' : values.row ? 'row' : undefined)
    if (wrong) throw invalidInput(`Leave out --${wrong} when using --names.`)
    const { output } = values
    if (output !== undefined) {
      if (!/\.json$/iu.test(output)) throw invalidInput('Use --output JOB.json to write a job.')
      if ((await nodeHost.present(output)) !== 'nothing')
        throw invalidInput(`"${output}" exists already. Choose a new name for the job.`)
    }
    const limits = await nodeHost.limits(values.limits, signal)
    const { findTableNames } = await import('../cite/node.ts')
    const { setFlagsFromString } = await import('node:v8')
    setFlagsFromString('--heap-growing-percent=50')
    const result = await findTableNames(positionals, {
      signal,
      names: values.names.filter(Boolean),
      all: values.all === true,
      ...(limits ? { limits } : {}),
      ...(await nodeHost.words(values.words, values['hidden-words'])),
      ...(values['max-cells'] === undefined
        ? {}
        : { maxCells: indexArgument(values['max-cells'], '--max-cells') }),
      ...(values['max-names'] === undefined
        ? {}
        : { maxNames: indexArgument(values['max-names'], '--max-names') }),
    })
    const hints = result.results.flatMap(({ groups }) =>
      groups.flatMap(({ each, title, columns, example, nameOnly }) => {
        const where = `${example.file} p. ${example.page}`
        if (nameOnly)
          return [
            `${where}  These values also name their rows. Check the table before choosing a column.`,
          ]
        if (!columns) return []
        const labels = columns.map((path) => path.join(' > ') || '(unnamed)').join(', ')
        const match = each
          ? `The names of the rows are below ${JSON.stringify(each)}. Use "each":"row" and set "heading" to a column.`
          : `The table title matches "${title}". Choose a row and a heading. Check the table on the page.`
        const list = labels ? `The columns are ${labels}.` : 'No columns have headings.'
        return [`${where}  ${match} ${list}`]
      }),
    )
    const details = escaped(hints.map((line) => line.replace(/\p{Cc}/gu, ' ')).join('\n'))
    if (output !== undefined) {
      if (!result.draft)
        throw invalidInput(
          details
            ? `No job was written.\n${details}`
            : 'No matching names. No job was written. Try fewer words or use --names alone.',
        )
      await mkdir(dirname(resolve(output)), { recursive: true })
      await nodeHost.write(
        output,
        new TextEncoder().encode(`${JSON.stringify(result.draft, null, 2)}\n`),
        false,
        signal,
      )
    }
    if (result.failed) process.exitCode = 2
    if (values.json) return escaped(JSON.stringify(result))
    const { namesText } = await import('./table-names.ts')
    return [namesText(result, positionals, output), details].filter(Boolean).join('\n')
  }
  if (values.all) throw invalidInput('Use --all with --names.')
  if (values['max-names'] !== undefined) throw invalidInput('Use --max-names with --names.')
  const { page, row, heading, output, pictures, overwrite = false, for: model } = values
  const check = checkName(values.check)
  const plan = check ? new (await import('../cite/check-places.ts')).CheckPlaces() : undefined
  if (check && output && /\.png$/iu.test(output))
    throw invalidInput('Use --output NEW.csv or NEW.json and --check NEW.png with different names.')
  const tokensOf = values['max-tokens']
  const { isMany, files, skipped, others } = await filesOf(positionals, output, signal)
  const form = formOf(values.csv === true, values.json === true, output, isMany)
  if (page !== undefined && isMany) throw invalidInput('--page chooses a page of one file.')
  if (!pictures && (tokensOf ?? model) !== undefined)
    throw invalidInput('--max-tokens and --for are about --pictures FOLDER.')
  const host = output
    ? await nodeHost.protect([output], [...files.map(({ path }) => path), values.limits])
    : nodeHost
  if (output && !overwrite && (await host.present(output)) !== 'nothing')
    throw invalidInput(`"${output}" exists already. Choose a new name, or add --overwrite.`)
  if (pictures && !overwrite && (await readdir(pictures).catch(() => [])).length)
    throw invalidInput(`"${pictures}" has files already. Choose a new folder, or add --overwrite.`)

  const cells = values['max-cells']
  const isShort = form === 'text' && !output
  const maxCells = cells === undefined ? isShort && printed : indexArgument(cells, '--max-cells')
  const limits = await host.limits(values.limits, signal)
  const options = {
    signal,
    ...(page === undefined ? {} : { page: indexArgument(page, '--page') }),
    ...(row ? { row } : {}),
    ...(heading ? { heading } : {}),
    ...(maxCells === false ? {} : { maxCells }),
    ...(limits ? { limits } : {}),
    ...(await host.words(values.words, values['hidden-words'])),
    ...(pictures || check ? await host.fonts(values.fonts) : {}),
  }
  const size = {
    ...(tokensOf === undefined ? {} : { maxTokens: indexArgument(tokensOf, '--max-tokens') }),
    ...(model === undefined ? {} : { for: model }),
  }

  const reads: Read[] = []
  const names = new Map<TableRow, string>()
  let [rows, count, notSure, drawn, withoutPicture] = [0, 0, 0, 0, 0]
  for (const [i, { name, path }] of files.entries()) {
    throwIfAborted(signal)
    try {
      const input = host.viewed(await host.open(path, signal))
      const tables = await openTables(input, {
        ...options,
        name,
      })
      try {
        const { answer } = tables
        if (plan) {
          const { sheetFile } = await import('../cite/check-sheets.ts')
          plan.tables(sheetFile(name, input, options), answer)
        }
        reads.push({ file: name, answer })
        for (const [t, table] of answer.tables.entries())
          for (const [r, one] of table.rows.entries()) {
            rows++
            count += one.values.length
            notSure += one.values.filter(({ sure }) => !sure).length
            if (!pictures) continue
            if (drawn >= mostPictures) {
              withoutPicture++
              continue
            }
            const picture = await tables.picture(one, size)
            if (!picture) continue
            const ending = picture.mimeType === 'image/png' ? 'png' : 'jpg'
            const saved = [
              pictures.replace(/[\\/]+$/u, ''),
              ...(isMany ? [name] : []),
              `p${table.page}-t${t + 1}-r${r + 1}.${ending}`,
            ].join('/')
            await mkdir(dirname(resolve(saved)), { recursive: true })
            const isThere = (await host.present(saved)) !== 'nothing'
            await host.write(saved, picture.bytes, isThere, signal)
            names.set(one, saved)
            drawn++
          }
      } finally {
        tables.close()
      }
    } catch (error) {
      throwIfAborted(signal)
      // One wrong file does not stop the others. A wrong flag would be wrong for all of them.
      if (
        !isMany ||
        (error instanceof ImageError &&
          error.code === 'INVALID_INPUT' &&
          !i &&
          error.message !== noPdf)
      )
        throw error
      reads.push({ file: name, failed: asFlags(reasonOf(error)) })
    }
    if (count > mostCells)
      throw invalidInput(
        `These files have more than ${mostCells} cells. Choose rows with --row, or read fewer files at once.`,
      )
    if (isMany && process.stderr.isTTY)
      process.stderr.write(
        `\r${i + 1} of ${files.length} files${i + 1 === files.length ? '\n' : ''}`,
      )
  }
  for (const { path, reason } of skipped)
    if (reason !== 'hidden') reads.push({ file: path, failed: reasons[reason] })

  const failed = reads.filter((read) => read.failed !== undefined).length
  const notes = [
    ...(others ? [`${others} other ${others === 1 ? 'file is' : 'files are'} no PDF.`] : []),
    ...(withoutPicture
      ? [
          `Only the first ${mostPictures} rows have a picture. Choose rows with --row, or read fewer files at once.`,
        ]
      : []),
  ]
  if (check && plan)
    notes.push(
      await saveSheets(
        check,
        plan,
        options,
        (files) => writeNewFiles(files, signal),
        'Choose fewer files or use --page on one file.',
      ),
    )
  else if (notSure) process.stderr.write(`${escaped(JSON.stringify(checkAgain('tables', args)))}\n`)
  const text = {
    text: () => textOf(reads, names, isMany),
    csv: () => csvOf(reads, names, isMany, pictures !== undefined),
    json: () => jsonOf(reads, names, notes),
  }[form]()
  if (output === undefined) {
    for (const note of notes) process.stderr.write(`${escaped(JSON.stringify(note))}\n`)
    if (failed) process.exitCode = 2
    return text
  }
  await mkdir(dirname(resolve(output)), { recursive: true })
  const isThere = (await host.present(output)) !== 'nothing'
  await host.write(output, new TextEncoder().encode(`${text}\n`), isThere, signal)
  return {
    schemaVersion: 1,
    output,
    files: reads.length,
    tables: reads.reduce((sum, { answer }) => sum + (answer?.tables.length ?? 0), 0),
    rows,
    values: count,
    notSure,
    ...(failed ? { filesNotRead: failed } : {}),
    ...(pictures ? { pictures: drawn, folder: join(pictures) } : {}),
    ...(notes.length ? { notes } : {}),
    ...(failed ? { exitCode: 2 } : {}),
  }
}

function textOf(reads: readonly Read[], names: ReadonlyMap<TableRow, string>, isMany: boolean) {
  const once = new NotesOnce()
  for (const { answer } of reads)
    for (const table of answer?.tables ?? [])
      once.add([...doubtsIn(table).map(({ note }) => note), ...table.notes.map(oneLine)])
  const blocks = reads.flatMap(({ file, answer, failed }) => [
    ...(isMany ? [`== ${file}`] : []),
    ...(failed === undefined ? [] : [failed]),
    ...(answer
      ? [
          ...answer.tables.map((table, i) =>
            tableText(table, i + 1, (row) => names.get(row), once),
          ),
          ...answer.notes.map(asFlags),
        ]
      : []),
  ])
  // A letter of a file must not reach the terminal as a command.
  return [...blocks, ...(once.lines().length ? [once.lines().join('\n')] : [])]
    .join('\n\n')
    .replace(/[\p{Cc}&&[^\n]]/gv, '\ufffd')
}

function csvOf(
  reads: readonly Read[],
  names: ReadonlyMap<TableRow, string>,
  isMany: boolean,
  hasPictures: boolean,
) {
  const csv = new CsvTable()
  for (const { file, answer, failed } of reads) {
    if (failed !== undefined) csv.note(file, failed)
    csv.add(file, answer?.tables ?? [], (row) => names.get(row))
    if (answer) for (const note of answer.notes) csv.note(file, asFlags(note))
  }
  return csv.text(isMany, hasPictures).replace(/\r\n$/u, '')
}

const jsonOf = (
  reads: readonly Read[],
  names: ReadonlyMap<TableRow, string>,
  notes: readonly string[],
) =>
  escaped(
    JSON.stringify({
      schemaVersion: 1,
      files: reads.map(({ file, answer, failed }) => ({
        file,
        ...(failed === undefined ? {} : { failed }),
        ...(answer && {
          ...answer,
          tables: answer.tables.map((table) => ({
            ...table,
            rows: table.rows.map((row) => {
              const picture = names.get(row)
              return picture ? { ...row, picture } : row
            }),
          })),
          notes: answer.notes.map(asFlags),
        }),
      })),
      ...(notes.length ? { notes } : {}),
    }),
  )
