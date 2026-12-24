import { statSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
import { message } from './browsers.ts'
import { examine } from './files.ts'
import { formats } from './formats.ts'

const port = parentPort
if (!port) throw Error('Start the checker with node scripts/format-check.ts')
port.on('message', async ({ path, name }: { path: string; name: string }) => {
  try {
    const format = formats[name]
    if (!format) throw Error('Choose a format')
    if (statSync(path).size > 256 << 20) throw Error('File exceeds 256 MiB')
    port.postMessage(await examine(path, format))
  } catch (e) {
    port.postMessage(message(e))
  }
})
