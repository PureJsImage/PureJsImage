import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

// Node.js 26 ends the process when it collects an open file handle, so this needs its own process.
it('survives views that nobody closed, and closes their files', async () => {
  const program = `
    const { openView, convert } = await import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)})
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { nodeDisk } = await import(${JSON.stringify(new URL('../src/view/node-disk.ts', import.meta.url).href)})
    const folder = await mkdtemp(${JSON.stringify(fileURLToPath(new URL('../.tmp/forgotten-', import.meta.url)))})
    const pixels = Buffer.from('P5 4 4 255\\n0123456789abcdef', 'latin1')
    const { bytes } = await convert(pixels, { format: 'png' })
    await writeFile(folder + '/a.png', bytes)
    const forget = async () => {
      await openView(folder + '/a.png')
      await nodeDisk(1000)
    }
    for (let i = 0; i < 5; i++) await forget()
    for (let i = 0; i < 20; i++) {
      gc()
      await new Promise((done) => setTimeout(done, 10))
    }
    await rm(folder, { recursive: true })
    console.log('still here')`
  const run = promisify(execFile)
  const { stdout } = await run(process.execPath, [
    '--expose-gc',
    '--input-type=module',
    '-e',
    program,
  ])
  expect(stdout.trim()).toBe('still here')
})

it('releases the input bytes of closed PDF pages and image views', async () => {
  const program = fileURLToPath(new URL('./helpers/closed-inputs.ts', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', program])
  expect(stdout.trim()).toBe('')
})
