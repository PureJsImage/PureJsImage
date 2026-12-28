import { expect, it, vi } from 'vitest'
import * as general from '../src/cite/node.ts'
import * as pdf from '../src/cite/pdf/node.ts'
import { ImageError } from '../src/errors.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { drawn, sheet } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { readerOf, scanOf } from './helpers/scan.ts'

const table = drawn([42, 180, 280, 380], 700, [
  ['Test', 'Power', 'Limit'],
  ['Idle', '3.20', '4.00'],
  ['High', '5.25', '6.00'],
])
const report = sheet(table.words, `${table.lines} 185 669 m 208 669 l S`)

// Compare the picture bytes and the results of both maps, including the edge of the picture.
function answer({ picture, ...rest }: pdf.CiteAnswer | pdf.ReopenedCitation) {
  if (!picture) return rest
  const { toFile, fromFile, ...fields } = picture
  return {
    ...rest,
    picture: fields,
    corners: [0, 1].map((edge) => {
      const point = toFile(edge * (picture.width - 1), edge * (picture.height - 1))
      return [point, fromFile(point.x, point.y)]
    }),
  }
}

async function compare(file: Uint8Array, question: pdf.CiteOptions) {
  const options = { maxEdge: 128, ...question }
  const all = await general.cite(file, options)
  const one = await pdf.cite(file, options)
  expect(answer(one)).toStrictEqual(answer(all))
  const [saved] = all.citations
  if (!one.picture || !saved) throw Error('Missing citation or picture')
  const json = JSON.stringify(saved)
  expect(pdf.checkCitation(json)).toStrictEqual(general.checkCitation(json))
  expect(answer(await pdf.openCitation(json, { file, maxEdge: 128 }))).toStrictEqual(
    answer(await general.openCitation(json, { file, maxEdge: 128 })),
  )
}

it('opens the same words, row and page region in either entry', async () => {
  expect(Object.keys(pdf).sort()).toEqual(Object.keys(general).sort())
  await compare(report, { find: '5.25', near: 'High', page: 1 })
  await compare(report, { row: 'High', heading: 'Power', format: 'jpeg' })
  await compare(report, { page: 1, region: { x: 50, y: 120, width: 200, height: 50 } })
})

const figure = pageFile('100 0 0 100 0 0 cm /X Do', '/XObject<</X 5 0 R>>', [
  streamObject(
    '/Subtype/Image/Width 4/Height 4/BitsPerComponent 8/ColorSpace/DeviceGray',
    'abcd'.repeat(4),
  ),
])

it('checks the covered digit again even when the saved warning was removed', async () => {
  const file = sheet([], 'BT /F 10 Tf 80 50 Td (45) Tj ET 1 g 79 48 6 12 re f', '', '800 100')
  for (const entry of [general, pdf]) {
    const answer = await entry.cite(file, { find: '45', maxEdge: 128 })
    const [saved] = answer.citations
    if (!saved) throw Error('Missing citation')
    const opened = await entry.openCitation({ ...saved, notes: [] }, { file, maxEdge: 128 })
    expect(answer.found).toBe('unclear')
    expect(opened.notes.join()).toContain('covered')
  }
})

it('reports a missing reader and names a word outside the scan', async () => {
  const typed = sheet([['23.4', 8, 12]], '', '', '64 32')
  const file = await scanOf(typed)
  for (const entry of [general, pdf]) {
    const answer = await entry.cite(file, { find: '23.4', words: readerOf(typed) })
    const [saved] = answer.citations
    if (!saved) throw Error('Missing citation')
    expect((await entry.openCitation(JSON.stringify(saved), { file })).same).toBe('unclear')
    await expect(
      entry.cite(file, {
        find: '23.4',
        words: () => ({
          by: 'reader',
          words: [{ text: 'far', x: -90, y: 0, width: 9, height: 9 }],
        }),
      }),
    ).rejects.toThrow('far')
  }
})

it('names a missing decoder when opening a PDF figure', async () => {
  vi.stubGlobal('TextDecoder', undefined)
  try {
    await expect(pdf.cite(figure, { dataset: 0 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      details: { missing: 'TextDecoder' },
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps figures and their samples in the PDF entry', async () => {
  await compare(figure, { dataset: 0 })
  await compare(figure, { dataset: 0, component: 0, measure: 'mean' })
  await compare(figure, { dataset: 0, component: 0, point: { x: 1, y: 2 } })
})

it('points spectral measurements to the general entry', async () => {
  await expect(
    pdf.cite(figure, {
      measure: {
        schemaVersion: 1,
        operation: 'ndvi',
        datasetId: 'B04',
        roi: { x: 0, y: 0, width: 1, height: 1 },
        maskClouds: false,
      },
    }),
  ).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('purejsimage/cite'),
  })
})

it('keeps table readings and every pixel of a check sheet', async () => {
  const tables = await pdf.readTables(report)
  expect(tables).toStrictEqual(await general.readTables(report))
  const result = await pdf.checkSheets(report, tables)
  expect(result.shown).toBe(1)
  expect(result).toStrictEqual(await general.checkSheets(report, tables))
})

it('points callers with other files to the general entry', async () => {
  const file = new TextEncoder().encode('Team,Power\nIdle,3.20\n')
  const {
    citations: [saved],
    picture,
  } = await general.cite(report, { find: '5.25', maxEdge: 128 })
  if (!saved || !picture) throw Error('Missing citation or picture')
  const plane = encodeGsf({ width: 2, height: 2, values: new Float32Array(4) })
  const tables = await general.readTables(report)
  for (const call of [
    () => pdf.cite(picture.bytes),
    () => pdf.cite(plane, { point: { x: 0, y: 1 } }),
    () => pdf.cite(file, { find: 'Idle' }),
    () => pdf.openCitation(saved, { file }),
    () => pdf.readTables(file),
    () => pdf.checkSheets(file, tables),
  ]) {
    const result = call()
    await expect(result).rejects.toThrow(ImageError)
    await expect(result).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining('purejsimage/cite'),
    })
  }
})
