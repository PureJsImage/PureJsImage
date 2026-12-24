import { ImageError } from '../../src/errors.ts'
import { formats } from './formats.ts'
import { peakBytes } from './peak.ts'

const f = formats[process.argv[2] ?? '']
if (!f) throw Error('Choose a format')
const header = await f.huge()
const start = process.memoryUsage.rss()
try {
  for await (const p of f.read(header)) {
    await p.read()[Symbol.asyncIterator]().next()
    break
  }
  throw Error('The reader accepted a huge image')
} catch (error) {
  if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
  console.log(Math.max(0, peakBytes() - start))
}
