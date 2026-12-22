import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type ConversionCase, caseName, parseCases } from './conversion-cases.ts'
import { type Converter, checkConversion, sourceOf } from './conversions.ts'

export const conversions = parseCases(
  readFileSync(join(import.meta.dirname, '../../fixtures/conversions.json'), 'utf8'),
)
/** The first cases cover the most pairs, so every pull request runs these. */
export const quickCount = 30

export function testConversions(
  converters: readonly Converter[],
  cases: readonly ConversionCase[],
): void {
  for (const converter of converters)
    for (const item of cases) {
      const source = sourceOf(item)
      if (!converter.takes(source, item.output)) continue
      it(`${converter.name}: ${caseName(item)}`, async () => {
        const known = converter.known?.(source, item.output)
        if (known === undefined) return expect(await checkConversion(converter, item)).toEqual([])
        const problems = await checkConversion(converter, item).catch((error: unknown) => [
          String(error),
        ])
        expect(problems, `This passes now. Remove it from "known": ${known}`).not.toEqual([])
      })
    }
}
