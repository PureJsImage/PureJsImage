import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareCommand } from '../src/blocks/compare/cli.ts'
import { pixels } from './helpers/second-image.ts'

const at = (name: string) => join('tests/fixtures/program-checks', name)
const [before, after] = [at('page-before.png'), at('page-after.png')]

describe('compare command', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-compare-'))
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))
  const run = (...args: string[]) => compareCommand(args, new AbortController().signal)

  it('prints the numbers and writes one picture', async () => {
    const output = join(folder, 'difference.png')
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['src/analysis/measurements/cli.ts', 'compare', before, after, '--output', output],
      { encoding: 'utf8', timeout: 15_000 },
    )
    expect([status, stderr]).toEqual([0, ''])
    expect(JSON.parse(stdout)).toMatchObject({
      different: 718 / (96 * 72),
      changes: [
        { x: 10, y: 8, width: 30, height: 12, different: 1 },
        { x: 60, y: 40, width: 21, height: 17 },
        { x: 90, y: 5, width: 1, height: 1 },
      ],
      output,
    })
    const picture = await pixels({ data: new Uint8Array(await readFile(output)), steps: [] })
    expect([picture.width, picture.height]).toEqual([304, 72])
    await expect(run(before, after, '--output', output)).rejects.toThrow('exists already')
    expect(await readdir(folder)).toEqual(['difference.png'])
  })

  it('compares one selected part, and gives no rectangles for equal images', async () => {
    const equal = { different: 0, mean: 0, largest: 0, similarity: 1, notes: [] }
    const facts = await run(before, after, '--region', '0,30,50,42')
    expect(facts).toMatchObject({ x: 0, y: 30, width: 50, height: 42, ...equal })
    expect(facts).not.toHaveProperty('changes')
  })

  it('says what it needs', async () => {
    await expect(run(before)).rejects.toThrow('Use purejsimage compare BEFORE AFTER')
    await expect(run(before, after, '--output', 'a.jpg')).rejects.toThrow('new .png name')
    await expect(run(before, after, '--channel', '0', '--channel', '1')).rejects.toThrow(
      'Duplicate --channel',
    )
  })
})
