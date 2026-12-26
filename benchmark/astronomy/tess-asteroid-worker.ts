// Reads one file in one process for tess-asteroid.ts, so that the peak memory belongs to this read.
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { readTessRows, tessFields } from './tess-asteroid-read.ts'

const [input, path] = process.argv.slice(2)
if (path === undefined) throw new Error('Use readFile, openAsBlob or FileSource, and a file')

/** Public ways to give the reader a file on disk. */
const open = async () => {
  switch (input) {
    case 'readFile': // The whole file in memory.
      return readFile(path)
    case 'openAsBlob': // Parts of the file, read by Node.
      return openAsBlob(path)
    case 'FileSource': // Parts of the file, read by the package.
      return (await import('purejsimage')).FileSource.open(path)
    default:
      throw new Error(`Unknown input ${input}`)
  }
}

const digests = new Map(tessFields.map((field) => [field, createHash('sha256')]))
const startRssKiB = process.resourceUsage().maxRSS
const start = performance.now()
const { x, y, cornerX, cornerY, sourceBytesRead } = await readTessRows(
  await open(),
  (field, samples) => digests.get(field)?.update(samples),
)
const seconds = (performance.now() - start) / 1000
const peakRssKiB = process.resourceUsage().maxRSS
console.log(
  JSON.stringify({
    seconds,
    startRssKiB,
    peakRssKiB,
    sourceBytesRead,
    fields: Object.fromEntries(
      Array.from(digests, ([field, digest]) => [field, digest.digest('hex')]),
    ),
    x: Array.from(x),
    y: Array.from(y),
    cornerX: Array.from(cornerX),
    cornerY: Array.from(cornerY),
  }),
)
