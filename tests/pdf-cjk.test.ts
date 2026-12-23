import { expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

function page(
  encoding: string,
  hex: string,
  ordering = '',
  options = '',
  objects: string[] = [],
  commands = '',
) {
  return pageFile(
    `BT /F 10 Tf 10 80 Td <${hex}> Tj ${commands} ET`,
    `/Font<</F<</Type/Font/Subtype/Type0/BaseFont/Test/Encoding ${encoding}/DescendantFonts[<</Subtype/CIDFontType2/CIDSystemInfo<</Registry(Adobe)/Ordering(${ordering})/Supplement 0>>>>]${options}>>>>`,
    objects,
  )
}

async function read(...args: Parameters<typeof page>) {
  const doc = await openPdfPages(page(...args))
  try {
    return await doc.text(1)
  } finally {
    doc.close()
  }
}

it.each([
  ['Japan1', '0cd40e8a07a0', '日本語'],
  ['Korea1', '0ce004b409af2475', '한국어갂'],
  ['GB1', '11cf0753', '中国'],
  ['CNS1', '107d1744', '臺灣'],
  ['KR', '00dd00de', '가각'],
])('reads %s CIDs without ToUnicode', async (ordering, hex, text) => {
  const result = await read('/Identity-H', hex, ordering)
  expect(result.lines.flat().map((w) => w[0])).toEqual([text])
  expect(result.notes).toEqual([])
})

it('keeps explicit ToUnicode and reports unknown CIDs', async () => {
  const result = await read('/Identity-H', '0cd4', 'Japan1', '/ToUnicode 5 0 R', [
    streamObject('', '1 beginbfchar <0cd4> <0041> endbfchar'),
  ])
  expect(result.lines.flat()[0]?.[0]).toBe('A')
  for (const ordering of ['Identity', 'Unknown', 'Japan1']) {
    const unknown = await read('/Identity-H', 'ffff', ordering)
    expect(unknown.lines.flat()[0]?.[0]).toBe('�')
    expect(unknown.notes.join()).toContain('ToUnicode')
  }
})
