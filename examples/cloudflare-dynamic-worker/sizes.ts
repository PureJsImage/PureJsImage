import { gzipSync } from 'node:zlib'
import { jobs, library } from './module.ts'

for (const job of jobs) {
  const text = await library(job, process.argv.includes('--checkout'))
  const uses = [
    'eval(',
    'new Function(',
    'import.meta.url',
    'import(',
    'new Worker(',
    'performance.now(',
    'setTimeout(',
    'Date.now(',
  ].filter((s) => text.includes(s))
  console.log(job, Buffer.byteLength(text), gzipSync(text).length, uses.join(' '))
}
