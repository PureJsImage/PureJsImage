import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { textFontFixture } from '../tests/text-font-fixture.ts'

declare const pageFonts: typeof import('../src/pdf-pages/fonts/index.ts') &
  typeof import('../src/readers/pdf/file.ts')

test('reads an embedded PDF font and reports a missing one without system fonts', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents:
        "export {File} from './src/readers/pdf/file.ts'; export {openPageFont} from './src/pdf-pages/fonts/index.ts'",
      resolveDir: process.cwd(),
    },
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'pageFonts',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing PDF font bundle')
  await page.addScriptTag({ content })
  const result = await page.evaluate(
    async (data) => {
      const file = new pageFonts.File(new Uint8Array())
      const font = await pageFonts.openPageFont(
        file,
        new Map([
          [
            'FontDescriptor',
            new Map([
              [
                'FontFile3',
                { id: 1, gen: 0, start: 0, dict: new Map(), inline: Uint8Array.from(data) },
              ],
            ]),
          ],
        ]),
      )
      const [a] = font.glyphs(Uint8Array.of(65))
      const plain = await pageFonts.openPageFont(
        file,
        new Map([['BaseFont', { name: 'Times-Roman' }]]),
      )
      const [b] = plain.glyphs(Uint8Array.of(65))
      return [a?.width, a?.outline?.x[2], plain.substitute, b?.width, !!b?.outline?.length]
    },
    Array.from(textFontFixture({ cff: {} })),
  )
  expect(result).toEqual([0.625, 0.5, 'Times-Roman', 0.722, true])
})
