import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { type Chain, openImage, type Program, run } from '../src/blocks/index.ts'
import { parseCheckFile } from './support/programs/checks.ts'

// `program-checks.test.ts` compares the JSON of these programs with other software.
const folder = join(import.meta.dirname, 'fixtures/program-checks')
const file = (name: string) => new File([readFileSync(join(folder, name))], name)
const checks = ['two-dates', 'planes'].flatMap((name) => {
  const { input, checks } = parseCheckFile(readFileSync(join(folder, `${name}.check.json`), 'utf8'))
  return checks.map((check) => ({ ...check, path: input.path }))
})

const isProgram = (value: unknown): value is Program =>
  typeof value === 'object' && value !== null && 'steps' in value

const after = openImage(file('after.tif'))
const before = openImage(file('before.tif'))
const depth = (channel: number) =>
  openImage(file('stack.tif'), { at: { channel, z: 'all' } }).project({ method: 'maximum' })
const cells = depth(0).blur({ sigma: 1 }).threshold({ above: 4823.323623438799 })
const drawn = openImage(file('cells.tif'), { kind: 'labels' })
const programs: Readonly<Record<string, Chain>> = {
  ratio: after.calculate({ formula: 'image / before', with: { before } }),
  change: after.calculate({ formula: 'image - before', with: { before } }),
  'brightness-inside-objects': cells.objects({ measure: depth(1) }),
  'bright-before': after.mask({ with: before.threshold({ above: 19961 }) }),
  'maximum-over-depth': depth(0),
  'objects-against-drawn-ones': cells.objects().match({ with: drawn }).compare({ with: drawn }),
}

it.each(Object.entries(programs))(
  'gives the same %s from JavaScript and JSON',
  async (name, chain) => {
    const check = checks.find((item) => item.name === name)
    if (!check) throw Error('There is no such check')
    const { open, steps, path, inputs = {} } = check
    const files = Object.entries(inputs).map(([id, path]) => [id, file(basename(path))])
    const json: unknown = JSON.parse(JSON.stringify({ version: 1, open, steps }))
    if (!isProgram(json)) throw Error('This is not a program')
    const saved = run(file(basename(path)), json, { inputs: Object.fromEntries(files) })
    if ('rowCount' in check.expect) {
      const table = await chain.table()
      expect(table.rows()).toEqual((await saved.table()).rows())
      expect(table.rowCount).toBe(check.expect.rowCount)
    } else expect((await chain.pixels()).data).toEqual((await saved.pixels()).data)
  },
)
