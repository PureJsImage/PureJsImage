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

it('releases the tables of a very wide resize', async () => {
  const program = `
    const { createImageLibrary } = await import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)})
    const { pngCodec } = await import(${JSON.stringify(new URL('../src/codecs/png.ts', import.meta.url).href)})
    const images = createImageLibrary([pngCodec])
    const resize = (from, to) =>
      images
        .fromRaw(new Uint8Array(from).fill(9), { width: from, height: 1, format: 'gray8' })
        .resize({ width: to, height: 1, fit: 'fill' })
        .png()
        .toBuffer()
    const held = async () => {
      for (let i = 0; i < 5; i++) {
        gc()
        await new Promise((done) => setTimeout(done, 10))
      }
      return process.memoryUsage().arrayBuffers
    }
    for (let i = 0; i < 3; i++) await resize(300, 200)
    const before = await held()
    await resize(99_999, 67_999)
    console.log((await held()) - before)`
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--expose-gc',
    '--input-type=module',
    '-e',
    program,
  ])
  // The two tables of this row need more than 7 MB.
  expect(Number(stdout)).toBeLessThan(1_000_000)
})
