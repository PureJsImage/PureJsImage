import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { systemFonts } from '../src/pdf-pages/system-fonts.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { tableOffset, textFontFixture } from './text-font-fixture.ts'

const folders: string[] = []
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-fonts-'))
  folders.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// Replace the fixture's name table with a Windows family record.
function font(name: string, weight = 400, italic = false, width = 5, src = textFontFixture()) {
  const bytes = Buffer.alloc(src.length + 18 + name.length * 2)
  bytes.set(src)
  const style = tableOffset(src, 'OS/2')
  bytes.writeUInt16BE(weight, style + 4)
  bytes.writeUInt16BE(width, style + 6)
  bytes.writeUInt16BE(Number(italic), style + 62)
  const entry = bytes.indexOf('name')
  bytes.writeUInt32BE(src.length, entry + 8)
  bytes.writeUInt32BE(bytes.length - src.length, entry + 12)
  const values = [0, 1, 18, 3, 1, 0x409, 1, name.length * 2, 0]
  for (let i = 0; i < values.length; i++) bytes.writeUInt16BE(values[i] ?? 0, src.length + i * 2)
  for (let i = 0; i < name.length; i++)
    bytes.writeUInt16BE(name.charCodeAt(i), src.length + 18 + 2 * i)
  return bytes
}

function page(label: string, text = 'A', extra = '', objects: string[] = []) {
  return pageFile(
    `BT /F 16 Tf 10 50 Td (${text}) Tj ET`,
    `/Font<</F<</Subtype/TrueType/BaseFont/${label} ${extra}>>>>`,
    objects,
  )
}
async function draw(input: Uint8Array, fonts: ReturnType<typeof systemFonts>) {
  // Check which faces won without putting private names in the page notes.
  const names = new Set<string>()
  const paper = await openPdfPages(input, {
    fonts(request, room) {
      const lookup = fonts(request, room)
      return (letter, code) => {
        const glyph = lookup(letter, code)
        if (glyph) names.add(glyph.name)
        return glyph
      }
    },
  })
  const result = await paper.draw(1)
  paper.close()
  return { notes: result.notes, names: [...names] }
}

it('finds names inside unrelated file names and keeps PDF widths for both calls', async () => {
  const dir = folder()
  mkdirSync(join(dir, 'faces'))
  writeFileSync(join(dir, 'Arial.ttf'), font('DejaVu Sans'))
  writeFileSync(join(dir, 'faces', 'one.TTF'), font('Liberation Sans'))
  const fonts = systemFonts(undefined, [dir])
  const paper = await openPdfPages(page('Helvetica', 'AA', '/FirstChar 65/Widths[1000]'), { fonts })
  expect((await paper.text(1)).lines.flat()).toEqual([['AA', 10, 37, 32, 16]])
  const { notes } = await paper.draw(1)
  expect((await draw(page('Helvetica'), fonts)).names).toEqual(['Liberation Sans'])
  expect(notes).toEqual([
    {
      kind: 'Helvetica drawn with a local font',
      count: 2,
      box: { x: 10, y: 42, width: 24, height: 8 },
    },
  ])
  paper.close()
  const plain = await openPdfPages(page('Helvetica'))
  expect((await plain.draw(1)).notes[0]?.kind).toBe('Font Helvetica replaced')
  plain.close()
})

it('resolves subset prefixes, commas, style aliases, and descriptor hints', async () => {
  const dir = folder()
  const choices = [
    font('Liberation Sans'),
    font('Arial'),
    font('Arial Bold Italic', 700, true),
    font('Tinos'),
    font('Cousine'),
    font('Compact Mono', 600, true, 3),
    font('Liberation Serif'),
    font('Nimbus Roman'),
  ]
  for (const [i, bytes] of choices.entries()) writeFileSync(join(dir, `${i}.ttf`), bytes)
  const fonts = systemFonts(undefined, [dir])
  for (const [label, name] of [
    ['ABCDEF+ArialMT', 'Arial'],
    ['Arial,BoldItalic', 'Arial Bold Italic'],
    ['Helvetica-BoldOblique', 'Arial Bold Italic'],
    ['Times-Roman', 'Nimbus Roman'],
    ['TimesNewRomanPSMT', 'Liberation Serif'],
    ['CourierNew', 'Cousine'],
  ] as const) {
    expect((await draw(page(label), fonts)).names).toEqual([name])
  }
  expect((await draw(page('Unknown', 'A', '/FontDescriptor<</Flags 2>>'), fonts)).names).toContain(
    'Liberation Serif',
  )
  const narrow = '/FontDescriptor<</Flags 65/FontWeight 600/FontStretch/Condensed>>'
  expect((await draw(page('Unknown', 'A', narrow), fonts)).names).toContain('Compact Mono')
})

it('checks each Unicode letter and combines substitutions in one note', async () => {
  const dir = folder(),
    system = folder()
  const file = font('Test')
  // Map only B through F. The PDF code for B is A in this example.
  const at = tableOffset(file, 'cmap') + 40
  file.writeUInt32BE(66, at)
  writeFileSync(join(dir, 'chosen.ttf'), file)
  writeFileSync(join(system, 'other.ttf'), font('Helvetica'))
  const fonts = systemFonts(dir, [system])
  const encoding = '/Encoding<</Differences[65 /B /A /Z]>>'
  const { notes, names } = await draw(page('Helvetica', 'ABCA', encoding), fonts)
  expect(names).toEqual(['Test', 'Helvetica'])
  expect(notes).toMatchObject([
    { kind: 'Helvetica drawn with a local font, built-in letters', count: 4 },
  ])
  expect((await draw(page('Helvetica', 'Z'), fonts)).notes[0]?.kind).toBe('Font Helvetica replaced')
  expect(
    (await draw(page('Helvetica', 'A', '/Encoding<</Differences[65 /Z]>>'), fonts)).notes[0]?.kind,
  ).toBe('Font Helvetica replaced')
})

it('uses the standard Symbol and ZapfDingbats encodings without borrowing Latin letters', async () => {
  const dir = folder()
  writeFileSync(join(dir, 'a.ttf'), font('Standard Symbols PS'))
  writeFileSync(join(dir, 'b.ttf'), font('D050000L'))
  writeFileSync(join(dir, 'c.ttf'), font('Helvetica'))
  const fonts = systemFonts(undefined, [dir])
  expect((await draw(page('Symbol'), fonts)).names).toEqual(['Standard Symbols PS'])
  expect((await draw(page('ZapfDingbats'), fonts)).names).toEqual(['D050000L'])
  expect((await draw(page('Helvetica'), fonts)).names).toEqual(['Helvetica'])
  // Check boxes of many forms name a Latin encoding for ZapfDingbats.
  const latin = '/Encoding/WinAnsiEncoding'
  expect((await draw(page('ZapfDingbats', 'A', latin), fonts)).names).toEqual(['D050000L'])
  const paper = await openPdfPages(page('ZapfDingbats', '3', latin))
  expect((await paper.text(1)).lines.flat().map((word) => word[0])).toEqual(['✓'])
})

it('skips a damaged face, reads a collection and leaves embedded fonts alone', async () => {
  const dir = folder()
  const broken = font('Helvetica')
  broken.writeUInt16BE(0, tableOffset(broken, 'head') + 18)
  writeFileSync(join(dir, 'a.ttf'), broken)
  const single = font('Arial')
  const collection = Buffer.alloc(16 + single.length)
  collection.write('ttcf')
  collection.writeUInt32BE(65536, 4)
  collection.writeUInt32BE(1, 8)
  collection.writeUInt32BE(16, 12)
  collection.set(single, 16)
  for (let i = 0; i < single.readUInt16BE(4); i++) {
    const p = 20 + 16 * i
    collection.writeUInt32BE(single.readUInt32BE(p) + 16, p + 16)
  }
  writeFileSync(join(dir, 'b.ttc'), collection)
  const fonts = systemFonts(undefined, [dir])
  expect((await draw(page('Helvetica'), fonts)).names).toEqual(['Arial'])
  const embedded = page('Helvetica', 'A', '/FontDescriptor<</FontFile2 5 0 R>>', [
    streamObject('', single.toString('latin1')),
  ])
  expect((await draw(embedded, fonts)).notes).toEqual([])
})

it('finishes 512 seeded damaged font files within the time limit', async () => {
  const dir = folder()
  const original = font('Test')
  const input = page('Test', 'AB')
  let seed = 173
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 512; i++) {
    const bytes = Buffer.from(original)
    for (let k = 0; k < 4; k++) bytes[random() % bytes.length] = random() >>> 24
    writeFileSync(
      join(dir, 'damaged.ttf'),
      i % 3 === 0 ? bytes.subarray(0, random() % bytes.length) : bytes,
    )
    const { notes } = await draw(input, systemFonts(undefined, [dir]))
    expect(notes, String(i)).toHaveLength(1)
  }
})

it('selects the language and style before reading a large CFF face', async () => {
  const dir = folder()
  for (const [i, name] of ['Noto Sans CJK JP', 'Noto Serif CJK KR', 'Noto Sans CJK KR'].entries()) {
    const bytes = font(name, 400, false, 5, textFontFixture({ cff: { cid: 3 } }))
    const path = join(dir, `${i}.otf`)
    const record = bytes.indexOf('CFF ')
    // Give the test face a sparse tail. The index still points at the small test glyphs.
    bytes.writeUInt32BE(16 << 20, record + 12)
    writeFileSync(path, bytes)
    truncateSync(path, bytes.readUInt32BE(record + 8) + (16 << 20))
  }
  const fonts = systemFonts(undefined, [dir])
  for (const [label, family] of [
    ['HYGothic-Medium', 'Sans'],
    ['HYSMyeongJo-Medium', 'Serif'],
  ]) {
    const input = pageFile(
      'BT /F 10 Tf 10 50 Td <0041> Tj ET',
      `/Font<</F<</Subtype/Type0/BaseFont/${label}/Encoding/UniKS-UCS2-H/DescendantFonts[<</FontDescriptor<</Flags 2>>>>]>>>>`,
    )
    expect((await draw(input, fonts)).names).toEqual([`Noto ${family} CJK KR`])
  }
})

it('keeps a private family name out of drawing notes', async () => {
  const dir = folder()
  writeFileSync(join(dir, 'personal.ttf'), font('Private Family'))
  const { notes } = await draw(page('Courier'), systemFonts(dir, []))
  expect(notes[0]?.kind).toBe('Courier drawn with a local font')
})
