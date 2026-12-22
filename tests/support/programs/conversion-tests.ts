import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type ConversionCase, caseName, parseCases } from './conversion-cases.ts'
import { type Converter, checkConversion } from './conversions.ts'

export const conversions = parseCases(
  readFileSync(join(import.meta.dirname, '../../fixtures/conversions.json'), 'utf8'),
)
// Keep 30 cases in the fast tier. The wide five-channel TIFF takes longer to convert.
export const quickConversions = conversions
  .filter((item) => caseName(item) !== 'uint32 x 5, wide, tiff deflate tiles to webp')
  .slice(0, 30)

export function testConversions(
  converters: readonly Converter[],
  cases: readonly ConversionCase[],
): void {
  for (const converter of converters)
    for (const item of cases) {
      if (!converter.takes(item)) continue
      it(`${converter.name}: ${caseName(item)}`, async () => {
        const known = converter.known?.(item)
        if (known === undefined) return expect(await checkConversion(converter, item)).toEqual([])
        const problems = await checkConversion(converter, item).catch((error: unknown) => [
          String(error),
        ])
        expect(problems, `This passes now. Remove it from "known": ${known}`).not.toEqual([])
      })
    }
}
