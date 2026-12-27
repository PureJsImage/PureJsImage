declare const library: typeof import('../src/collect/index.ts')

import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { drawn, sheet } from '../tests/helpers/cite.ts'

const page = (power: string) => {
  const table = drawn([72, 222, 322, 422], 700, [
    ['Quantity', 'Limit (mW)', 'Measured (W)'],
    ['Output power', '45000', power],
    ['Idle power', '900', '0.2'],
  ])
  return Array.from(sheet(table.words, table.lines))
}

test('answers a job about selected files without a disk', async ({ page: tab }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/collect/index.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'library',
    platform: 'browser',
    write: false,
  })
  const address = 'https://collect.test/'
  await tab.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await tab.goto(address)
  await tab.addScriptTag({ content: outputFiles[0]?.text ?? '' })
  const result = await tab.evaluate(
    async (pages) => {
      const files = pages.map((bytes, i) => new File([Uint8Array.from(bytes)], `report-${i}.pdf`))
      const row = 'Output power'
      const job = {
        values: {
          power: { row, heading: 'Measured', unit: 'W', max: 'limit' },
          limit: { row, heading: 'Limit', unit: 'W' },
        },
      }
      const lines = []
      const pictures: (string | undefined)[] = []
      for await (const { lines: found } of library.collect(files, job))
        for (const line of found) {
          lines.push(line)
          pictures.push(line.picture?.mimeType)
        }
      return {
        table: library
          .csvOf(lines)
          .split('\r\n')
          .map((line) => line.split(',').slice(0, 9).join()),
        pictures,
        hashes: new Set(lines.map(({ citations: [first] }) => first?.file.sha256)).size,
      }
    },
    [page('41.5'), page('46.1')],
  )
  expect(result).toEqual({
    table: [
      'file,name,item,state,value,unit,min,max,within',
      'report-0.pdf,power,,yes,41.5,W,,45,yes',
      'report-0.pdf,limit,,yes,45,W,,,',
      'report-1.pdf,power,,yes,46.1,W,,45,no',
      'report-1.pdf,limit,,yes,45,W,,,',
      '',
    ],
    pictures: ['image/png', 'image/png', 'image/png', 'image/png'],
    hashes: 2,
  })
})
