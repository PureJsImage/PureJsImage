// node scripts/saved-programs.ts : freeze the steps of this version and what a program for each of them gives.
// The file goes to tests/fixtures/saved-programs. Later versions must take the same programs and give the same numbers.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describeBlocks, run } from '../src/blocks/index.ts'

type Program = Parameters<typeof run>[1]
const root = resolve(import.meta.dirname, '..')
export const savedPrograms = join(root, 'tests/fixtures/saved-programs')
const inputs = ['levels.tif', 'colors.tif', 'holes.tif', 'page-before.png'].map(
  (name) => `program-checks/${name}`,
)

/** Six digits, so that the last bit of `Math.exp` on another computer does not count. */
const rounded = (value: unknown) => {
  if (typeof value !== 'number') return value
  // JSON has no NaN.
  return Number.isFinite(value) ? Number(value.toPrecision(6)) : null
}

/** The size of the image, the mean of each component and the first rows of the table. */
export async function resultOf(file: string, program: Program) {
  const input = readFileSync(join(root, 'tests/fixtures', file))
  const image = run(new Uint8Array(input), program)
  const { data, width, height, components } = await image.pixels()
  const channels = components.length
  const sums = new Float64Array(channels)
  for (let i = 0; i < data.length; i++) {
    const value = Number(data[i])
    if (Number.isFinite(value)) sums[i % channels] = (sums[i % channels] ?? 0) + value
  }
  const mean = Array.from(sums, (sum) => rounded(sum / (width * height)))
  const last = describeBlocks().find(({ name }) => name in (program.steps.at(-1) ?? {}))
  const rows = last?.table ? (await image.table()).rows() : []
  return {
    width,
    height,
    mean,
    count: rows.length,
    rows: rows
      .slice(0, 2)
      .map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [key, rounded(value)])),
      ),
  }
}

if (process.argv[1] === import.meta.filename) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const steps = describeBlocks().map(({ name, accepts, gives, table, parameters, example }) => ({
    name,
    accepts,
    gives,
    table,
    parameters,
    example,
  }))
  const results = []
  for (const { name, example } of steps) {
    const before = results.length
    let problem: unknown
    // A saved program is JSON, so it has no type until it is checked.
    const program = JSON.parse(JSON.stringify({ version: 1, steps: example }))
    const stack = { ...program, open: { at: { channel: 0, z: 'all' } } }
    for (const file of [...inputs, 'program-checks/stack.tif'])
      try {
        const used = file.endsWith('stack.tif') ? stack : program
        results.push({ step: name, file, program: used, result: await resultOf(file, used) })
      } catch (error) {
        problem = error
      }
    if (results.length === before) console.log(`No result for ${name}: ${problem}`)
  }
  mkdirSync(savedPrograms, { recursive: true })
  writeFileSync(
    join(savedPrograms, `${version}.json`),
    `${JSON.stringify({ library: version, steps, results }, null, 1)}\n`,
  )
  console.log(version, steps.length, 'steps', results.length, 'results')
}
