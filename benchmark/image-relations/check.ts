import { type ChildProcess, execFileSync, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { defaultInputs, type Inputs, repository, wrongInputs } from './check/inputs.ts'
import { isPart, type Part, partNames, tasksOf } from './check/parts.ts'
import { type Answer, judge, type Rows, tally } from './check/score.ts'
import type { Result, Task } from './check/task.ts'
import type { Reply } from './check/worker.ts'

/** What `expected.json` holds for the whole check and for a quick run. */
interface Recorded {
  /** One hash per part for all pictures that the check makes. */
  readonly pictures: Partial<Record<Part, string>>
  readonly rows: Rows
}
const expectedFile = fileURLToPath(new URL('expected.json', import.meta.url))
const usage = `node benchmark/image-relations/check.ts
  --only locate,copies,compare,view  only these parts
  --jobs 4                           processes at once
  --quick                            a tenth of the questions
  --write                            record the numbers of this run in expected.json
  --corpus DIR                       checkout of codec-corpus
  --files DIR                        files of check/sources.json
  --out FILE                         the report`

/** Run every task in one of `jobs` processes, long ones first. */
async function runAll(tasks: readonly Task[], jobs: number, inputs: Inputs, quick: boolean) {
  const waiting = [...tasks].sort((a, b) => b.cost - a.cost)
  const results = new Map<string, Result>()
  const errors: { id: string; error: string }[] = []
  /** Processor time of every task. */
  const seconds: Record<string, number> = {}
  const worker = fileURLToPath(new URL('check/worker.ts', import.meta.url))
  const one = () =>
    new Promise<void>((done) => {
      let child: ChildProcess | undefined
      let current: Task | undefined
      const next = () => {
        current = waiting.shift()
        if (!current) {
          child?.disconnect()
          child = undefined
          done()
          return
        }
        child ??= start()
        child.send(current.id)
      }
      const start = () => {
        const made = fork(worker, [inputs.corpus, inputs.files, quick ? 'quick' : 'all'])
        made.on('message', (reply: Reply) => {
          if ('error' in reply) errors.push(reply)
          else {
            results.set(reply.id, reply.result)
            seconds[reply.id] = reply.seconds
          }
          if (process.stderr.isTTY)
            process.stderr.write(`\r${results.size + errors.length} of ${tasks.length} tasks`)
          next()
        })
        made.on('exit', (code, signal) => {
          if (made !== child || !current) return
          // The process ended in the middle of a task. Start another one for the next task.
          errors.push({ id: current.id, error: `The process ended with ${signal ?? code}` })
          child = undefined
          next()
        })
        return made
      }
      next()
    })
  await Promise.all(Array.from({ length: Math.min(jobs, waiting.length) }, one))
  if (process.stderr.isTTY) process.stderr.write('\r\u001b[K')
  return { results, errors, seconds }
}

const picturesOf = (part: Part, results: ReadonlyMap<string, Result>) => {
  const hash = createHash('sha256')
  for (const [id, { digest }] of [...results].sort(([a], [b]) => (a < b ? -1 : 1)))
    if (id.startsWith(`${part}/`)) hash.update(`${id} ${digest}\n`)
  return hash.digest('hex')
}

function readRecorded(): Record<string, Recorded> {
  try {
    return JSON.parse(readFileSync(expectedFile, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {}
    throw error
  }
}

/** Only the rows of some parts. A row starts with the name of its part. */
const rowsOf = (rows: Rows, parts: readonly Part[]): Rows =>
  Object.fromEntries(
    Object.entries(rows).filter(([row]) => parts.some((part) => row.startsWith(`${part}, `))),
  )

function table(rows: Rows): string {
  const cells = Object.entries(rows).map(([row, { open, held }]) => [
    row,
    ...[open, held].flatMap(({ asked, right, wrong }) => [
      asked ? `${right} of ${asked}` : '-',
      asked || wrong ? String(wrong) : '-',
    ]),
  ])
  const lines = [['', 'right', 'wrong', 'set aside: right', 'wrong'], ...cells]
  const widths = lines[0]?.map((_, i) => Math.max(...lines.map((line) => line[i]?.length ?? 0)))
  return lines
    .map((line) =>
      line
        .map((cell, i) => (i ? cell.padStart(widths?.[i] ?? 0) : cell.padEnd(widths?.[i] ?? 0)))
        .join('  '),
    )
    .join('\n')
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      only: { type: 'string', default: partNames.join() },
      jobs: { type: 'string', default: '4' },
      quick: { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
      corpus: { type: 'string', default: defaultInputs.corpus },
      files: { type: 'string', default: defaultInputs.files },
      out: { type: 'string', default: join(repository, '.tmp/image-relations/report.json') },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    console.log(usage)
    return 0
  }
  const asked = values.only.split(',')
  const parts = partNames.filter((part) => asked.includes(part))
  const jobs = Number(values.jobs)
  if (!asked.every(isPart) || !Number.isSafeInteger(jobs) || jobs < 1) {
    console.error(`Unknown part or number of jobs.\n${usage}`)
    return 2
  }
  const inputs = { corpus: resolve(values.corpus), files: resolve(values.files) }
  const problems = wrongInputs(inputs)
  if (problems.length) {
    console.error(problems.slice(0, 5).join('\n'))
    if (problems.length > 5) console.error(`And ${problems.length - 5} more files.`)
    console.error('See "Get the pictures" in benchmark/image-relations/README.md.')
    return 2
  }

  const started = performance.now()
  const tasks = parts.flatMap((part) => tasksOf(part, inputs, values.quick))
  const run = await runAll(tasks, jobs, inputs, values.quick)
  const { results, errors } = run
  const seconds = Math.round((performance.now() - started) / 1000)
  const answers: Answer[] = tasks.flatMap(({ id }) => results.get(id)?.answers ?? [])
  const rows = tally(answers)
  const made = Object.fromEntries(parts.map((part) => [part, picturesOf(part, results)]))
  const mode = values.quick ? 'quick' : 'full'
  const all = readRecorded()
  const before = all[mode] ?? { pictures: {}, rows: {} }
  const { worse, better } = judge(rows, rowsOf(before.rows, parts))
  const other = parts.filter((part) => made[part] !== before.pictures[part])

  const out = resolve(values.out)
  mkdirSync(dirname(out), { recursive: true })
  const misses = answers.filter(({ asked, right, wrong }) => right < asked || wrong > 0)
  const report = {
    mode,
    parts,
    node: process.version,
    seconds,
    rows,
    worse,
    better,
    errors,
    misses,
    /** Seconds of processor time. */
    tasks: run.seconds,
  }
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)

  console.log(table(rows))
  console.log(`\n${seconds} s with ${jobs} jobs. Every miss: ${out}`)
  for (const { id, error } of errors) console.error(`\n${id} failed: ${error}`)
  if (errors.length) return 1
  if (values.write) {
    const kept = rowsOf(
      before.rows,
      partNames.filter((part) => !parts.includes(part)),
    )
    const recorded: Recorded = {
      pictures: { ...before.pictures, ...made },
      rows: Object.fromEntries(
        Object.entries({ ...kept, ...rows }).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    }
    writeFileSync(expectedFile, `${JSON.stringify({ ...all, [mode]: recorded }, null, 2)}\n`)
    execFileSync('npx', ['biome', 'format', '--write', expectedFile], { cwd: repository })
    console.log(`Recorded in ${relative(process.cwd(), expectedFile)}.`)
    return 0
  }
  if (other.length)
    console.log(
      `The made pictures of ${other.join(', ')} are not the recorded ones. A change in this folder,` +
        ' another version of sharp or another processor can be the reason.',
    )
  if (better.length) {
    const only = parts.length < partNames.length ? ` --only ${parts.join()}` : ''
    const quick = values.quick ? ' --quick' : ''
    console.log(`\nBetter than recorded:\n  ${better.join('\n  ')}`)
    console.log(
      `Record it: node benchmark/image-relations/check.ts${only}${quick} --write, and the same ${
        values.quick ? 'without --quick' : 'with --quick'
      }.`,
    )
  }
  if (worse.length) console.error(`\nWorse than recorded:\n  ${worse.join('\n  ')}`)
  return worse.length ? 1 : 0
}

if (import.meta.main) process.exitCode = await main()
