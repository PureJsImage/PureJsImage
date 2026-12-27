import { extname } from 'node:path'
import { commandArguments, nearest, onceEach } from '../../cli/arguments.ts'
import {
  checkNewFile,
  endingOf,
  endings,
  formatsOf,
  isZarrFolder,
  writeFiles,
} from '../../cli/files.ts'
import { invalidInput } from '../../errors.ts'
import { cliMessage, commandInput } from '../../inspect/cli.ts'
import type { FileResult, OutputFormat, Outputs, Program } from '../../programs/types.ts'
import { blocks } from '../check.ts'
import type { ManyTable } from '../many/table.ts'
import { run, runMany } from '../node.ts'
import type { Table } from '../table.ts'
import { answerOr, lists, named, openingFlags, programOf } from './program.ts'

const options = {
  ...openingFlags,
  region: { type: 'string' },
  out: { type: 'string', multiple: true },
  each: { type: 'string' },
} as const

/** Rows to print when the table goes to no file. */
const shown = 10

interface Target {
  readonly name: string
  readonly path: string
  readonly format: OutputFormat | 'csv' | 'json'
}

const tables: Readonly<Record<string, readonly ('csv' | 'json')[]>> = {
  '.csv': ['csv'],
  '.json': ['json'],
}

function formatOf(path: string, wanted: string | undefined): Target['format'] {
  if (isZarrFolder(path))
    throw invalidInput(`This command writes OME-Zarr as one file. End "${path}" in .zarr.zip.`)
  const ending = endingOf(path) ?? extname(path).toLowerCase()
  const known: readonly Target['format'][] = tables[ending] ?? endings[ending] ?? []
  const [first] = known
  if (!first)
    throw invalidInput(
      `End the name "${path}" in one of ${Object.keys({ ...endings, ...tables }).join(', ')}.`,
    )
  const format = wanted === undefined ? first : known.find((name) => name === wanted)
  if (format) return format
  throw invalidInput(
    `The program gives ${wanted}, but "${path}" ends in ${ending}. Choose a name that fits.`,
  )
}

const exampleOf = (path: string) =>
  tables[extname(path).toLowerCase()]
    ? `table=${path}`
    : formatsOf(path)
      ? `picture=${path}`
      : 'table=cells.csv'

/** Other commands write with --output, so it is typed here as well. */
function outHint(name: string, value: string) {
  const meant = nearest(name, [...Object.keys(options), 'output'])
  return meant === 'out' || meant === 'output'
    ? `Use --out NAME=FILE, such as --out ${exampleOf(value)}.`
    : undefined
}

/** What to make for each `--out`: an output of the program, a named step, or the last step. */
function targetsOf(list: readonly string[], { outputs = {}, steps }: Program) {
  const targets: Target[] = []
  const wanted: Record<string, Outputs[string]> = {}
  const names = steps.flatMap((step) =>
    typeof step === 'object' && step && 'name' in step && typeof step.name === 'string'
      ? [step.name]
      : [],
  )
  for (const text of list) {
    const [name, path] = named(text, '--out', exampleOf(text))
    if (targets.some((target) => target.name === name || target.path === path))
      throw invalidInput(`--out has "${name}" or its file twice.`)
    const output = Object.hasOwn(outputs, name) ? outputs[name] : undefined
    const format = formatOf(path, output?.format)
    targets.push({ name, path, format })
    if (output) wanted[name] = { ...output, format }
    else if (names.includes(name)) wanted[name] = { from: name, format }
    else if (name === 'table' || name === 'picture') wanted[name] = { format }
    else
      throw invalidInput(
        `There is no output "${name}". Use ${[...new Set([...Object.keys(outputs), ...names, 'table', 'picture'])].join(', ')}.`,
      )
  }
  return { targets, wanted }
}

const fileFacts = ({ path }: Target, { mimeType, size, width, height }: FileResult) =>
  mimeType.startsWith('image/')
    ? { file: path, mimeType, size, width, height }
    : { file: path, mimeType, size }

/** The first rows, for a table that goes to no file. */
function preview(table: Table | ManyTable) {
  const { rowCount, columns } = table
  return {
    rowCount,
    columns: columns.map(({ name, unit }) => ({ name, ...(unit ? { unit } : {}) })),
    rows:
      'printedRow' in table
        ? Array.from({ length: Math.min(rowCount, shown) }, (_, i) => table.printedRow(i))
        : table.rows(shown),
    ...(rowCount > shown
      ? { more: `These are the first ${shown} rows. Add --out table=NEW.csv for all.` }
      : {}),
  }
}

/** One text for results from the same steps. Warnings come last. */
function joinReports(reports: readonly string[]) {
  const lines = [...new Set(reports.flatMap((report) => report.split('\n')))]
  const isCheck = (line: string) => line.startsWith('CHECK ')
  return [...lines.filter((line) => !isCheck(line)), ...lines.filter(isCheck)].join('\n')
}

async function runOne(
  file: string,
  list: readonly string[],
  { program, options }: Awaited<ReturnType<typeof programOf>>,
  signal: AbortSignal,
) {
  const { targets, wanted } = targetsOf(list, program)
  const chain = run(commandInput(file), program, options)
  const measures = program.steps.some((step) =>
    Object.keys(step).some((name) => blocks.get(name)?.table),
  )
  if (!targets.length) {
    if (!measures)
      throw invalidInput(
        'This program measures nothing, so there is nothing to print. Add --out picture=NEW.png, or a step such as objects.',
      )
    const table = await chain.table()
    const { report, exact } = table
    return { schemaVersion: 1, report, exact, ...preview(table), program: table.program }
  }
  const results = await chain.results(wanted)
  const made = targets.flatMap((target) => {
    const result = results[target.name]
    return result ? [{ target, result }] : []
  })
  await writeFiles(
    made.map(({ target, result }) => ({ path: target.path, data: result.bytes })),
    signal,
  )
  const [longest] = made
    .map(({ result }) => result.program)
    .sort((a, b) => b.steps.length - a.steps.length)
  const changes = made.flatMap(({ result }) => result.changes)
  return {
    schemaVersion: 1,
    report: joinReports(made.map(({ result }) => result.report)),
    exact: made.every(({ result }) => result.exact),
    outputs: Object.fromEntries(
      made.map(({ target, result }) => [target.name, fileFacts(target, result)]),
    ),
    ...(changes.length ? { changes } : {}),
    program: longest && {
      ...longest,
      outputs: Object.assign({}, ...made.map(({ result }) => result.program.outputs)),
    },
  }
}

async function runAll(
  files: readonly string[],
  list: readonly string[],
  each: string | undefined,
  { program, options }: Awaited<ReturnType<typeof programOf>>,
  signal: AbortSignal,
) {
  const { targets } = targetsOf(list, program)
  const [target, ...others] = targets
  if (others.length || (target && target.format !== 'csv' && target.format !== 'json'))
    throw invalidInput('Several files give one table. Use --out table=NEW.csv or table=NEW.json.')
  const [first = '', ...more] = files
  const table = await runMany(
    more.length ? files.map(commandInput) : commandInput(first),
    program,
    each === undefined ? options : { ...options, each },
  )
  const { failed, skipped, results, report, exact, rowCount } = table
  if (target) {
    const data = target.format === 'csv' ? table.toCSV() : JSON.stringify(table)
    await writeFiles([{ path: target.path, data }], signal)
  }
  const unmet = failed.some(({ code }) => code === 'EXPECT_FAILED')
  return {
    schemaVersion: 1,
    report: cliMessage(report),
    exact,
    ...(target ? { rowCount, outputs: { [target.name]: { file: target.path } } } : preview(table)),
    failed: failed.map((failure) => ({ ...failure, message: cliMessage(failure.message) })),
    skipped,
    exitCode: unmet ? 3 : results.length ? 0 : 1,
  }
}

/**
 * `purejsimage run PROGRAM.json FILE... [--out NAME=FILE]`. One file gives any outputs. Several
 * files, a folder or `--each` give one table.
 */
export async function runCommand(args: string[], signal: AbortSignal) {
  const { positionals, tokens, values } = commandArguments(
    'run',
    args,
    options,
    Object.keys(options),
    outHint,
  )
  onceEach(tokens, lists)
  const [path, ...files] = positionals
  const [first] = files
  if (!path || !first)
    throw invalidInput('Use purejsimage run PROGRAM.json FILE [--out NAME=FILE].')
  const { out = [], each, ...rest } = values
  for (const text of out) {
    const [, destination] = named(text, '--out', exampleOf(text))
    await checkNewFile(destination)
  }
  const job = await programOf(path, rest, signal)
  try {
    const { isFolder } = await import('../many/folder.ts')
    return files.length > 1 || each !== undefined || (await isFolder(commandInput(first)))
      ? await runAll(files, out, each, job, signal)
      : await runOne(first, out, job, signal)
  } catch (error) {
    return answerOr(error)
  }
}
