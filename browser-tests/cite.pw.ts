import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import {
  cite as citeInNode,
  openCitation as openInNode,
  readTables as tablesInNode,
} from '../src/cite/node.ts'
import { sheet } from '../tests/helpers/cite.ts'
import { npyFile } from '../tests/helpers/engine-job.ts'
import { powerReport } from '../tests/helpers/merged-table.ts'
import { readerOf, scanOf } from '../tests/helpers/scan.ts'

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
    '0.2 0.5 0.9 RG 0.4 w 60 652 m 420 716 l S 0.93 0.95 1 rg 60 654 360 16 re f 0 g',
  )

const bundled = async (entry = 'src/cite/index.ts') => {
  const { outputFiles } = await build({
    entryPoints: [entry],
    platform: 'browser',
    format: 'iife',
    globalName: 'citations',
    bundle: true,
    write: false,
  })
  return outputFiles[0]?.text ?? ''
}

function pdfTest(title: string, run: (page: Page) => Promise<void>) {
  for (const entry of ['src/cite/index.ts', 'src/cite/pdf/index.ts']) {
    test(`${entry} ${title}`, async ({ page }) => {
      await page.addScriptTag({ content: await bundled(entry) })
      await run(page)
    })
  }
}

pdfTest('finds and reopens a PDF value with the pixels of Node.js', async (page) => {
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
    { file: true, words: true, pixels: true, parts: true, value: true },
  ])
  expect(browser.citation?.value).toEqual({ kind: 'words', value: 23.4, unit: 'W' })
  expect(browser.other).toEqual(['no', '24.1'])
  if (!browser.citation) throw new Error('The browser found nothing')
  expect(await openInNode(browser.citation, { file: first, name: 'fans.pdf' })).toMatchObject({
    same: 'yes',
  })

  // Removing the warning from the citation cannot hide a patch over the first digit.
  const input = sheet([], 'BT /F 10 Tf 80 50 Td (45) Tj ET 1 g 79 48 6 12 re f', '', '800 100')
  const result = await page.evaluate(
    async (bytes) => {
      const file = Uint8Array.from(bytes)
      const answer = await citations.cite(file, { find: '45' })
      const [saved] = answer.citations
      if (!saved) throw Error('Missing citation')
      const opened = await citations.openCitation({ ...saved, notes: [] }, { file })
      return { found: answer.found, notes: opened.notes }
    },
    [...input],
  )
  expect(result.found).toBe('unclear')
  expect(result.notes.join()).toContain('covered')
})

test('calculates the numbers of Node.js in a browser, and calculates them again', async ({
  page,
}) => {
  // Measurements need Web Crypto, which browsers give only to secure pages.
  await page.route('https://cite.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Numbers</title>' }),
  )
  await page.goto('https://cite.test/')
  await page.addScriptTag({ content: await bundled() })
  const map = await readFile('tests/fixtures/scientific-containers/raman.wdf')
  const request = JSON.parse(await readFile('examples/verified-measurements/raman.json', 'utf8'))
  const at = { shift: 1 }
  const ways = [
    { at, point: { x: 2, y: 1 } },
    { at, region: { x: 0, y: 0, width: 2, height: 2 }, measure: 'mean' as const },
    { measure: request },
    { measure: { ...request, above: 1.5, take: 1 } },
    { measure: { ...request, order: 'highest', take: 1, reject: 'spectrum', saturation: 65535 } },
    { at, measure: { version: 1 as const, steps: [{ statistics: {} }] }, column: 'max' },
  ]
  for (const options of ways) {
    const [citation] = (await citeInNode(map, { ...options, name: 'raman.wdf' })).citations
    if (!citation?.value) throw new Error('Node.js gave no number')
    const value = { ...citation.value, value: Number(citation.value.value) + 1 }
    const browser = await page.evaluate(
      async ({ bytes, options, texts }) => {
        const file = new File([Uint8Array.from(bytes)], 'raman.wdf')
        const { citations: made } = await citations.cite(file, JSON.parse(options))
        const answers = []
        for (const text of texts) {
          const { same, checks } = await citations.openCitation(text, { file })
          answers.push([same, checks.value])
        }
        return { made: made[0], answers }
      },
      {
        bytes: [...map],
        options: JSON.stringify(options),
        texts: [JSON.stringify(citation), JSON.stringify({ ...citation, value })],
      },
    )
    expect(browser).toEqual({
      made: citation,
      answers: [
        ['yes', true],
        ['no', false],
      ],
    })
  }
})

pdfTest('cites a scan whose words a function of the page reads from the PNG', async (page) => {
  const typed = sheet(
    rows.flatMap((row, i) => row.map((text, j) => [text, columns[j] ?? 0, 700 - 20 * i] as const)),
  )
  const scan = await scanOf(typed)
  const pages: Parameters<ReturnType<typeof readerOf>>[0][] = []
  const node = await citeInNode(scan, {
    find: '23.4',
    name: 'scan.pdf',
    words: (seen) => {
      pages.push(seen)
      return readerOf(typed)(seen)
    },
  })
  const [seen] = pages
  if (!seen) throw new Error('Nobody was asked for the words')
  const answer = await readerOf(typed)(seen)
  const browser = await page.evaluate(
    async ({ bytes, answer, outside }) => {
      const pictures: unknown[] = []
      const words = async (seen: import('../src/cite/index.ts').PageToRead) => {
        const picture = await createImageBitmap(new Blob([Uint8Array.from(seen.bytes)]))
        pictures.push([picture.width, picture.height, seen.width, seen.height, seen.page])
        return answer
      }
      const pdf = new File([Uint8Array.from(bytes)], 'scan.pdf')
      const { found, reason, citations: made } = await citations.cite(pdf, { find: '23.4', words })
      const again = await citations.openCitation(JSON.stringify(made[0]), { file: pdf, words })
      const without = await citations.openCitation(JSON.stringify(made[0]), { file: pdf })
      const mistake = await citations
        .cite(pdf, {
          find: '23.4',
          words: () => ({ by: 'reader', words: [{ ...outside, x: -90 }] }),
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : ''))
      return { found, reason, made, pictures, same: [again.same, without.same], mistake }
    },
    { bytes: [...scan], answer, outside: { text: 'far', x: 0, y: 0, width: 9, height: 9 } },
  )
  expect(browser.pictures.slice(0, 1)).toEqual([
    [seen.width, seen.height, seen.width, seen.height, 1],
  ])
  expect(browser.found).toBe('yes')
  expect(browser.reason).toBe(node.reason)
  expect(browser.made).toEqual(JSON.parse(JSON.stringify(node.citations)))
  expect(browser.made[0]?.notes.join()).toContain('reader 1.0 read these words')
  expect(browser.same).toEqual(['yes', 'unclear'])
  expect(browser.mistake).toContain('far')
})

test('keeps small terms and 64-bit extrema when reopening a number', async ({ page }) => {
  await page.addScriptTag({ content: await bundled() })
  const results = await page.evaluate(
    async (inputs) => {
      const values = []
      for (const { bytes, measure } of inputs) {
        const file = new File([Uint8Array.from(bytes)], 'values.npy')
        const [saved] = (await citations.cite(file, { measure, maxTokens: 64 })).citations
        if (!saved) throw Error('No citation')
        const checked = await citations.openCitation(JSON.stringify(saved), { file, maxTokens: 64 })
        values.push([saved.value?.value, checked.value?.value, checked.same])
      }
      return values
    },
    [
      { bytes: [...npyFile(2, Float64Array.of(1e16, 1, -1e16, 3))], measure: 'mean' as const },
      {
        bytes: [...npyFile(2, BigUint64Array.of(2n ** 53n + 1n, 2n ** 53n + 3n))],
        measure: 'maximum' as const,
      },
    ],
  )
  expect(results).toEqual([
    [1, 1, 'yes'],
    ['9007199254740995', '9007199254740995', 'yes'],
  ])
})

pdfTest('reads the tables of a PDF in a browser as Node.js does', async (page) => {
  const pdf = powerReport()
  const node = await tablesInNode(pdf)
  expect(node.tables[0]?.rows).toHaveLength(4)
  const [all, filtered, names] = await page.evaluate(
    async (bytes) => {
      const file = new File([Uint8Array.from(bytes)], 'power.pdf')
      return [
        await citations.readTables(file),
        await citations.readTables(file, { row: 'Standby power', heading: 'Limit' }),
        await citations.findTableNames([file], { names: ['limit'] }),
      ] as const
    },
    [...pdf],
  )
  expect(all).toEqual(JSON.parse(JSON.stringify(node)))
  const limits = filtered.tables[0]?.rows.flatMap(({ values }) => values)
  expect(limits?.map(({ number, unit, sure }) => [number, unit, sure])).toEqual([
    [500, 'mW', true],
    [500, 'mW', true],
    [500, 'mW', true],
  ])
  expect(names.results[0]?.groups[0]).toMatchObject({
    files: 1,
    by: 'heading',
    heading: 'Limit (mW)',
    example: { file: 'power.pdf', page: 1 },
  })
  // A search by name reads all pages.
  expect(names.pagesPerFile).toBeUndefined()
  expect(names.draft?.values.limit?.ask).toHaveLength(1)

  const crossed = sheet(
    rows.flatMap((row, i) => row.map((text, j) => [text, columns[j] ?? 0, 700 - 20 * i] as const)),
    '198 663 m 224 663 l S',
  )
  const result = await page.evaluate(
    async (bytes) => {
      const file = new File([Uint8Array.from(bytes)], 'sample.pdf')
      const { sheets, shown } = await citations.checkSheets(file, await citations.readTables(file))
      const png = sheets[0]
      if (!png) throw Error('No sheet')
      const image = await createImageBitmap(new Blob([Uint8Array.from(png)]))
      return { shown, width: image.width }
    },
    [...crossed],
  )
  expect(result.shown).toBeGreaterThan(0)
  expect(result.width).toBeLessThanOrEqual(1568)
})
