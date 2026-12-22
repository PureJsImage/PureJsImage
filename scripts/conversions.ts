/**
 * The conversion matrix outside the tests.
 *
 *   node scripts/conversions.ts --plan          write tests/fixtures/conversions.json again
 *   npx biome format --write tests/fixtures/conversions.json
 *   node scripts/conversions.ts [--large]       run the small cases, or the large ones at night
 *   node scripts/conversions.ts --save folder   also save the outputs for scripts/program-checks/open.py
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  caseName,
  caseRow,
  parseCases,
  planCases,
} from '../tests/support/programs/conversion-cases.ts'
import { checkConversion, sourceOf } from '../tests/support/programs/conversions.ts'
import { convertConverter } from '../tests/support/programs/convert-adapter.ts'
import { blocksConverter, photoConverter } from '../tests/support/programs/converters.ts'
import { npy } from '../tests/support/programs/files.ts'

const { values: options } = parseArgs({
  options: {
    plan: { type: 'boolean', default: false },
    large: { type: 'boolean', default: false },
    save: { type: 'string' },
  },
})
const path = join(import.meta.dirname, '../tests/fixtures/conversions.json')
if (options.plan) {
  const rows = planCases().map((item) => `  ${JSON.stringify(caseRow(item))}`)
  writeFileSync(path, `[\n${rows.join(',\n')}\n]\n`)
  console.log(`${rows.length} cases`)
  process.exit()
}

const { save } = options
if (save) mkdirSync(save, { recursive: true })
const manifest: object[] = []
let failed = 0
const cases = parseCases(readFileSync(path, 'utf8'))
for (const [index, item] of cases.entries()) {
  if ((item.size === 'large') !== options.large) continue
  for (const converter of [blocksConverter, photoConverter, convertConverter]) {
    if (!converter.takes(item)) continue
    const known = converter.known?.(item)
    const start = performance.now()
    let problems: readonly string[]
    try {
      problems = await checkConversion(converter, item)
      if (save) {
        const source = sourceOf(item)
        const { bytes } = await converter.convert(source, item.output)
        const file = `${index}-${converter.name}.${item.output === 'cog' ? 'tif' : item.output}`
        writeFileSync(join(save, file), bytes)
        writeFileSync(join(save, `${index}.source.npy`), npy(source.image))
        const { photo } = source
        manifest.push({ file, source: `${index}.source.npy`, photo, known: known ?? null, ...item })
      }
    } catch (error) {
      problems = [error instanceof Error ? error.message : String(error)]
    }
    const wrong = known ? !problems.length : problems.length > 0
    if (wrong) failed++
    const time = `${Math.round(performance.now() - start)} ms`
    const state = wrong ? 'FAIL' : known ? 'known' : 'ok'
    console.log(`${state}  ${converter.name}: ${caseName(item)}  ${time}`)
    if (wrong && known) console.log(`      It passes now: ${known}`)
    for (const problem of problems) console.log(`      ${problem}`)
  }
}
if (save) writeFileSync(join(save, 'manifest.json'), JSON.stringify(manifest, undefined, 1))
console.log(`${failed} failed`)
process.exitCode = failed ? 1 : 0
