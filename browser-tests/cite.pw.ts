import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { cite as citeInNode, openCitation as openInNode } from '../src/cite/node.ts'
import { sheet } from '../tests/helpers/cite.ts'

declare const citations: typeof import('../src/cite/index.ts')

const columns = [72, 200, 320]
const rows = [
  ['Mode', 'Power (W)', 'Noise (dB)'],
  ['Low', '17.9', '31.2'],
  ['High', '23.4', '44.7'],
]
const file = (high: string) =>
  sheet(
    rows.flatMap((row, i) =>
      row.map((text, j) => [text === '23.4' ? high : text, columns[j] ?? 0, 700 - 20 * i] as const),
    ),
    // A shading and a thin turned line, whose edges depend on rounding.
    '0.2 0.5 0.9 RG 0.4 w 60 652 m 420 716 l S 0.93 0.95 1 rg 60 654 360 16 re f',
  )

test('finds a value and opens a citation in a browser with the pixels of Node.js', async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: ['src/cite/index.ts'],
    platform: 'browser',
    format: 'iife',
    globalName: 'citations',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
  const [first, later] = [file('23.4'), file('24.1')]
  const node = await citeInNode(first, { find: '23.4', name: 'fans.pdf' })
  const [citation] = node.citations
  if (!citation || !node.picture) throw new Error('Node.js found nothing')
  const browser = await page.evaluate(
    async ({ bytes, changed, json }) => {
      const pdf = new File([Uint8Array.from(bytes)], 'fans.pdf')
      const answer = await citations.cite(pdf, { find: '23.4' })
      const again = await citations.openCitation(json, { file: pdf })
      const other = await citations.openCitation(json, {
        file: new Blob([Uint8Array.from(changed)]),
      })
      return {
        found: answer.found,
        citation: answer.citations[0],
        picture: [...(answer.picture?.bytes ?? [])],
        tokens: answer.picture?.tokens,
        again: [again.same, again.reason, again.checks],
        other: [other.same, other.regions[0]?.text],
        read: citations.checkCitation(json).find,
      }
    },
    { bytes: [...first], changed: [...later], json: JSON.stringify(citation) },
  )
  expect(browser).toMatchObject({ found: 'yes', tokens: node.picture.tokens, read: '23.4' })
  // The hashes of the pixels are in here.
  expect(browser.citation).toEqual(citation)
  const raw = (bytes: Uint8Array) => sharp(bytes).raw().toBuffer()
  expect(await raw(Uint8Array.from(browser.picture))).toEqual(await raw(node.picture.bytes))
  expect(browser.again).toEqual([
    'yes',
    'The file, the words and the pixels are the same.',
    { file: true, words: true, pixels: true, parts: true },
  ])
  expect(browser.other).toEqual(['no', '24.1'])
  if (!browser.citation) throw new Error('The browser found nothing')
  expect(await openInNode(browser.citation, { file: first, name: 'fans.pdf' })).toMatchObject({
    same: 'yes',
  })
})
