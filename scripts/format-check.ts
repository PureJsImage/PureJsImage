import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import { browsers, message } from './format-check/browsers.ts'
import { type FileResult, paths } from './format-check/files.ts'
import { formats } from './format-check/formats.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    files: { type: 'string', multiple: true },
    jobs: { type: 'string', default: '3' },
    json: { type: 'string' },
    fuzz: { type: 'string' },
  },
})
const name = positionals[0] ?? ''
const format = Object.hasOwn(formats, name) ? formats[name] : undefined
const jobs = Number(values.jobs)
if (
  !format ||
  !values.files?.length ||
  positionals.length !== 1 ||
  !Number.isInteger(jobs) ||
  jobs < 1 ||
  jobs > 3
)
  throw Error(
    'Run node scripts/format-check.ts psd --files DIR [--jobs 1-3] [--json OUT.json] [--fuzz LOG]',
  )
const files: FileResult[] = []
const errors: string[] = []
const seen = new Set<string>()
const queue = paths(values.files, format)
let next = 0
// Keep one process slot for each independent program. A stuck read must not stop the other files.
async function work() {
  let worker: Worker | undefined
  try {
    for (let i = next++; i < queue.length; i = next++) {
      const path = queue[i]
      if (!path) continue
      const current = worker ?? new Worker(new URL('./format-check/worker.ts', import.meta.url))
      worker = current
      try {
        const file = await new Promise<FileResult>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Read exceeded 120 seconds')), 120000)
          timer.unref()
          current.once('error', reject)
          current.once('exit', () => reject(Error('Worker exited early')))
          current.once('message', (result: FileResult | string) => {
            clearTimeout(timer)
            current.removeAllListeners('error')
            current.removeAllListeners('exit')
            if (typeof result === 'string') reject(Error(result))
            else resolve(result)
          })
          current.postMessage({ name, path })
        })
        if (seen.has(file.sha256)) continue
        seen.add(file.sha256)
        files.push(file)
        console.error(
          files.length,
          path.split('/').pop(),
          file.writer,
          file.hashes.length,
          file.error,
          file.regionErrors,
          file.differences,
          file.comparisons.filter((x) => !x.pass),
        )
      } catch (e) {
        errors.push(`${path} ${message(e)}`)
        await current.terminate()
        worker = undefined
      }
    }
  } finally {
    await worker?.terminate()
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, 2, queue.length) }, work))
files.sort((a, b) => a.path.localeCompare(b.path))
const save = (data: unknown) => {
  if (values.json) writeFileSync(values.json, `${JSON.stringify(data, null, 2)}\n`)
}
save({ files, errors })
const engines = await browsers(name, files, jobs).catch((e: unknown) => {
  errors.push(`Browser run failed. ${message(e)}`)
  return {}
})
save({ files, errors, engines })
const { report } = await import('./format-check/report.ts')
const result = await report(name, format, files, errors, engines, values.fuzz)
save(result)
console.log(JSON.stringify({ name, pass: result.pass, rows: result.rows, errors }, null, 2))
if (!result.pass) process.exitCode = 1
