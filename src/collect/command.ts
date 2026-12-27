import { dirname, relative, resolve } from 'node:path'
import { commandArguments, onceEach } from '../cli/arguments.ts'
import { checkName, saveSheets } from '../cli/check.ts'
import type { CommandHost } from '../cli/host.ts'
import { invalidInput } from '../errors.ts'
import { indexArgument } from '../inspect/flags.ts'
import { writeNewFiles } from '../inspect/output.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { isRecord } from '../json-value.ts'
import { checkFolder, collectFolder } from './folder.ts'
import { checkedJob } from './job.ts'
import { commandName } from './name.ts'
import { needsPerson, states } from './report.ts'

const string = { type: 'string' } as const
const flags = {
  job: string,
  output: string,
  check: string,
  fonts: string,
  limits: string,
  'max-seconds': string,
} as const
const mostFile = 2 ** 24

type Host = Pick<CommandHost<string | URL>, 'program' | 'fonts' | 'limits'>

async function jsonOf(text: string, what: string): Promise<unknown> {
  const isText = /^\s*\{/u.test(text)
  const { readFile, stat } = await import('node:fs/promises')
  if (!isText) {
    const info = await stat(text).catch(() => undefined)
    if (!info?.isFile()) throw invalidInput(`There is no file at ${quoted(text)} for ${what}.`)
    if (info.size > mostFile) throw invalidInput(`${quoted(text)} is too large for ${what}.`)
  }
  try {
    return JSON.parse(isText ? text : await readFile(text, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError)
      throw invalidInput(`${isText ? what : quoted(text)} is no JSON. ${error.message}`)
    throw error
  }
}

/** A `measure` can name a file beside the job. The result has what is in it. */
async function withMeasures(value: unknown, folder: string): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((one) => withMeasures(one, folder)))
  if (!isRecord(value)) return value
  const entries = Object.entries(value).map(async ([key, one]) => [
    key,
    key === 'measure' && typeof one === 'string' && /\.json$/iu.test(one)
      ? await jsonOf(resolve(folder, one), '"measure"')
      : key === 'measure'
        ? one
        : await withMeasures(one, folder),
  ])
  return Object.fromEntries(await Promise.all(entries))
}

async function jobOf(text: string) {
  const value = await jsonOf(text, '--job')
  const folder = /^\s*\{/u.test(text) ? '.' : dirname(text)
  return checkedJob(await withMeasures(value, folder))
}

/** Show how far a run is, on a terminal. A program that reads the answer gets only the answer. */
function progress() {
  const { stderr } = process
  if (!stderr.isTTY) return {}
  return {
    onProgress: ({
      completed,
      total,
      waiting,
    }: {
      completed: number
      total: number
      waiting?: boolean
    }) => {
      stderr.write(waiting ? '\rWaiting for another run' : `\r${completed} of ${total} files`)
      if (completed === total && !waiting) stderr.write('\n')
    },
  }
}

const slashed = (path: string) => path.replace(/[\\/]+$/u, '')

/** `purejsimage evidence FOLDER --job JOB.json --output RESULT`, or with `--check` for a result. */
export async function collectCommand(host: Host, args: readonly string[], signal: AbortSignal) {
  // A bare --check reopens the citations of a finished run.
  const end = args.indexOf('--')
  const hasJob = args.slice(0, end < 0 ? args.length : end).some((arg) => /^--job(=|$)/u.test(arg))
  const inputArgs = args.map((arg, i) =>
    arg === '--check' &&
    (end < 0 || i < end) &&
    (i + 1 === args.length ||
      args[i + 1]?.startsWith('--') ||
      (!hasJob && !args[i + 1]?.toLowerCase().endsWith('.png')))
      ? '--check='
      : arg,
  )
  const { values, positionals, tokens } = commandArguments(commandName, inputArgs, flags)
  const given = onceEach(tokens, [])
  const [first, ...more] = positionals
  const { job, output, check } = values
  if (first === undefined)
    throw invalidInput(
      `Use purejsimage ${commandName} FOLDER --job JOB.json --output RESULT, or purejsimage ${commandName} RESULT --check.`,
    )
  const seconds = values['max-seconds']
  const limits = await host.limits(values.limits, signal)
  const options = { signal, ...(limits ? { limits } : {}), ...(await host.fonts(values.fonts)) }
  const name = checkName(check || undefined)
  const plan = name ? new (await import('../cite/check-places.ts')).CheckPlaces() : undefined
  const pictures = async () =>
    name && plan
      ? {
          pictures: await saveSheets(
            name,
            plan,
            options,
            (files) => writeNewFiles(files, signal),
            'Run the job on fewer files or choose a page in the job.',
          ),
        }
      : {}
  if (check !== undefined && (!name || (job === undefined && output === undefined))) {
    const wrong = ['job', 'output', 'max-seconds'].find((name) => given.has(name))
    if (wrong) throw invalidInput(`--check looks at a result that is there. Leave out --${wrong}.`)
    const [input, ...rest] = more
    if (rest.length)
      throw invalidInput(
        `Use purejsimage ${commandName} RESULT --check, with the folder of the files behind RESULT when it has moved.`,
      )
    const found = await checkFolder(
      first,
      {
        ...options,
        ...(input === undefined ? {} : { input }),
      },
      plan,
    )
    const isWhole =
      !found.gone.length && !found.changed.length && !found.added.length && found.table
    const exitCode = found.same.no ? 1 : found.same.unclear || !isWhole ? 2 : 0
    return { schemaVersion: 1, ...found, ...(await pictures()), ...(exitCode ? { exitCode } : {}) }
  }
  if (job === undefined || output === undefined)
    throw invalidInput(
      `Give --job a JSON file with the questions, and --output a new folder. purejsimage ${commandName} --help has an example.`,
    )
  const result = await collectFolder(
    positionals,
    output,
    await jobOf(job),
    {
      ...options,
      ...progress(),
      ...(seconds === undefined ? {} : { maxSeconds: indexArgument(seconds, '--max-seconds') }),
    },
    plan,
  )
  const { found, folder: base, ...facts } = result
  const open = states
    .filter((state) => needsPerson({ state }))
    .reduce((sum, one) => sum + found[one], 0)
  const exitCode = open ? 2 : found.no ? 1 : 0
  const { outside } = facts
  const folder = slashed(output)
  return {
    schemaVersion: 1,
    ...facts,
    ...(await pictures()),
    found,
    table: `${folder}/table.csv`,
    report: `${folder}/report.html`,
    next: [
      open
        ? `${open} ${open === 1 ? 'line needs' : 'lines need'} a person.`
        : 'No line has a doubt.',
      ...(outside
        ? [`${outside} ${outside === 1 ? 'value is' : 'values are'} outside the limit.`]
        : []),
      ...(open || outside ? ['The report starts with them, each with its picture.'] : []),
    ].join(' '),
    check: `${host.program} ${commandName} ${quoted(folder)} ${quoted(relative('.', base) || '.')} --check`,
    ...(exitCode ? { exitCode } : {}),
  }
}
