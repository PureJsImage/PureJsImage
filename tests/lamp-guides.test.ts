import { spawnSync } from 'node:child_process'
import { cp, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  commands,
  folder,
  type Printed,
  printedFile,
  replaceReport,
  steady,
} from '../scripts/lamp-run.ts'
import { cite, openCitation } from '../src/cite/node.ts'
import { nodeHost } from '../src/cli/node-host.ts'
import { collectCommand } from '../src/collect/command.ts'

const again = 'Run node scripts/lamp-samples.ts and read the guide again.'
const printed: Printed = JSON.parse(await readFile(printedFile, 'utf8'))
let work = ''
beforeAll(async () => {
  work = await realpath(await mkdtemp(join(tmpdir(), 'lamps-')))
  for (const name of ['reports', 'lamps.json'])
    await cp(join(folder, name), join(work, name), { recursive: true })
})
afterAll(() => rm(work, { recursive: true, force: true }))

/** What a command of the guide prints now, with paths from the folder of the reader. */
async function run(name: 'evidence' | 'check') {
  const paths = /^(?:reports|result|lamps\.json)$/u
  const args = commands[name]
    .split(' ')
    .slice(1)
    .map((word) => (paths.test(word) ? join(work, word) : word))
  const host = {
    program: 'npx purejsimage',
    fonts: async () => ({}),
    limits: async () => undefined,
  }
  const answer = await collectCommand(host, args, new AbortController().signal)
  return steady(
    JSON.stringify(answer, null, 2)
      .replaceAll(`${work}/`, '')
      .replace(/"check": .*/u, ''),
  )
}
const shown = (name: keyof Printed) => steady(printed[name].replace(/"check": .*/u, ''))
const text = async (path: string) => steady(await readFile(path, 'utf8'))
const pixels = async (path: string) => sharp(path).raw().toBuffer({ resolveWithObject: true })

it('shows the table, the report and the answers that the program writes', async () => {
  expect(await run('evidence'), again).toBe(shown('evidence'))
  const kept = await readdir(join(folder, 'result'), { recursive: true, withFileTypes: true })
  const files = kept
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name).slice(folder.length + 1))
  expect(files).toHaveLength(24)
  for (const name of files)
    if (name.endsWith('.png'))
      expect(await pixels(join(work, name)), again).toEqual(await pixels(join(folder, name)))
    else
      expect(await text(join(work, name)), `${name}. ${again}`).toBe(await text(join(folder, name)))

  await replaceReport(work)
  expect(await run('check'), again).toBe(shown('check'))
})

it('shows the place in the scan that Tesseract found', async () => {
  const scan = join(folder, 'reports/lamp-108.pdf')
  const citation = JSON.parse(await readFile(join(folder, 'full-load.json'), 'utf8'))
  const seen = await openCitation(citation, { file: scan })
  expect(seen.checks).toMatchObject({ file: true, pixels: true })
  const { found, reason, places } = JSON.parse(printed.scan)
  expect(places).toMatchObject([{ text: citation.regions[0].text, row: 'Full load' }])
  // The guide shows this misread unit.
  expect(printed.text).toContain('790 [? Ix]')
  // The program is on few computers. Another version can read other words.
  const { stdout } = spawnSync('tesseract', ['--version'], { encoding: 'utf8' })
  if (!stdout?.startsWith('tesseract 5.5.0\n')) return
  const { signal } = new AbortController()
  const answer = await cite(scan, {
    row: 'Full load',
    heading: 'Reading',
    signal,
    ...(await nodeHost.words('tesseract', undefined)),
  })
  expect([answer.found, answer.reason]).toEqual([found, reason])
})
