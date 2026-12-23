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

it.each([
  ['H', '467c4b5c', '日本'],
  ['EUC-H', '41c6fccbdc8eb142', 'A日本ｱB'],
  ['90ms-RKSJ-H', '4193fa967bb142', 'A日本ｱB'],
  ['90msp-RKSJ-H', '4193fa', 'A日'],
  ['90pv-RKSJ-H', '4193fa', 'A日'],
  ['UniJIS-UCS2-HW-H', '004165e5', 'A日'],
  ['UniJIS-UTF8-H', '41e697a5', 'A日'],
  ['UniJIS-UTF16-H', 'd840dc0065e5', '𠀀日'],
  ['UniKS-UTF32-H', '000000410000d55c', 'A한'],
  ['UniAKR-UTF16-H', 'ac00ac01', '가각'],
  ['KSC-EUC-H', '41c7d1b1db', 'A한글'],
  ['KSCms-UHC-H', '418141c7d1', 'A갂한'],
  ...['GB-EUC', 'GBK-EUC', 'GBKp-EUC', 'GBK2K'].map((n) => [`${n}-H`, '41d6d0cec4', 'A中文']),
  ['GBK2K-H', '419532823642', 'A𠀀B'],
  ...['B5pc', 'ETen-B5', 'ETenms-B5', 'HKscs-B5'].map((n) => [`${n}-H`, '41a4a4a4e5', 'A中文']),
])('reads %s with mixed code lengths', async (n, hex, text) => {
  const result = await read(`/${n}`, hex)
  expect(result.lines.flat().map((w) => w[0])).toEqual([text])
})
it('inherits a predefined map and applies local CID overrides', async () => {
  const result = await read('5 0 R', '4193fa', 'Japan1', '', [
    streamObject('', '/90ms-RKSJ-H usecmap 1 begincidchar <41> 3722 endcidchar'),
  ])
  expect(result.lines.flat()[0]?.[0]).toBe('本日')
})
it('keeps punctuation and mixed Latin between gaps, with the right column first', async () => {
  const result = await read(
    '/UniJIS-UTF16-V',
    '65e530020041',
    '',
    '',
    [],
    '50 0 Td <672c> Tj 0 -25 Td <0042> Tj',
  )
  expect(result.lines).toEqual([
    [
      ['本', 55, 20, 10, 10],
      ['B', 55, 45, 10, 10],
    ],
    [['日。A', 5, 20, 10, 30]],
  ])
})
