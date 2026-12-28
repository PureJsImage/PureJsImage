import { gzipSync } from 'node:zlib'
import { jobs, library } from './module.ts'

const checkout = process.argv.includes('--checkout')
for (const job of jobs) {
  if (job === 'cite-pdf' && !checkout) continue
  const text = await library(job, checkout)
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
