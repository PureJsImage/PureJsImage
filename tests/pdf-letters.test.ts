import { expect, it, vi } from 'vitest'
import { throwIfAborted } from '../src/abort.ts'
import { ImageError } from '../src/errors.ts'
import { openPdfPages } from '../src/pdf-pages/index.ts'
import { Turns } from '../src/turns.ts'
import { contours, letterFont } from './helpers/letter-font.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')
const hex = (ids: readonly number[]) =>
  `<${ids.map((id) => id.toString(16).padStart(4, '0')).join('')}>`
const show = (ids: string, x = 10, y = 80, font = 'F') =>
  `BT /${font} 10 Tf ${x} ${y} Td ${ids} Tj ET`
async function read(code: string, resources: string, extra: string[] = [], maxPageSteps?: number) {
  const paper = await openPdfPages(pageFile(code, resources, extra, '', '', '400 100'), {
    limits: maxPageSteps ? { maxPageSteps } : {},
  })
  const { lines, notes } = await paper.text(1)
  paper.close()
  return { text: lines.map((line) => line.map(([word]) => word).join(' ')).join('\n'), notes }
}
/** A Type 0 font whose codes are glyph numbers. The font file is object `file`. */
const composite = (name: string, file: number, map = '') =>
  `<</Subtype/Type0/BaseFont/ABCDEF+${name}/Encoding/Identity-H${map}/DescendantFonts[<<` +
  `/Subtype/CIDFontType2/DW 600/FontDescriptor<</Flags 4/FontFile2 ${file} 0 R>>>>]>>`
const fontFile = (texts: readonly string[]) => streamObject('', latin1(letterFont(texts)))
const toUnicode = (codes: readonly (readonly [number, number])[]) =>
  streamObject(
    '',
    `1 begincodespacerange <0000> <ffff> endcodespacerange ${codes.length} beginbfchar ${codes
      .map((pair) => pair.map((n) => `<${n.toString(16).padStart(4, '0')}>`).join(' '))
      .join('\n')} endbfchar`,
  )

const sentence = 'Max output power 23.5 dBm at 2480 MHz, channel 78: see page 16'
/** The glyphs of a subset keep their numbers. The others are empty, but not missing. */
const inOrder = (shift: number, text = sentence) =>
  Array.from({ length: 127 - shift }, (_, id) => {
    const c = String.fromCharCode(id + shift)
    return id && text.includes(c) && c !== ' ' ? c : ''
  })
const ids = (text: string, shift: number) => [...text].map((c) => c.charCodeAt(0) - shift)

it('reads a subset that keeps the glyph order of its font', async () => {
  for (const shift of [29, 31, 17]) {
    const page = await read(
      show(hex(ids(sentence, shift))),
      `/Font<</F ${composite('Some', 5)}>>`,
      [fontFile(inOrder(shift))],
    )
    expect(page.text).toBe(sentence)
    expect(page.notes.join()).toContain(
      'Letters of ABCDEF+Some come from the glyph order of the font. Check a number in the drawing.',
    )
  }
})

it('reads a space that is a single point', async () => {
  const letters = ['', 'point', ...'EILNOS']
  const ids = Array.from({ length: 64 }, (_, i) => letters.indexOf(String.fromCharCode(32 + i)))
  const map = [3, 0, 0xf020, [1, ...ids.slice(1).map((id) => Math.max(0, id))]] as const
  const page = await read(
    show('(LINE NOISE)'),
    '/Font<</F<</Subtype/TrueType/BaseFont/ABCDEF+Some/FontDescriptor<</Flags 4/MissingWidth 600' +
      '/FontFile2 5 0 R>>>>>>',
    [streamObject('', latin1(letterFont(letters, [map])))],
  )
  expect(page.text).toBe('LINE NOISE')
})

it('keeps a letter unknown when its shape does not agree with the order', async () => {
  const texts = inOrder(29)
  // The place of the 3 holds an 8.
  texts['3'.charCodeAt(0) - 29] = '8'
  const page = await read(show(hex(ids(sentence, 29))), `/Font<</F ${composite('Some', 5)}>>`, [
    fontFile(texts),
  ])
  expect(page.text).toBe(sentence.replace('3', '�'))
  expect(page.notes.join()).toContain('Unknown letter in ABCDEF+Some. Export with ToUnicode.')
})

it('gives no letters when a program closed the gaps between its glyphs', async () => {
  // Without a Q, each later capital moves to the place of the letter before it.
  for (const text of ['ABCDEFGHIJKLMNOPRSTUVWXYZ', 'abcdefghijklmnopqrstuvwz']) {
    for (const first of [1, 4, 40]) {
      const texts = [...Array.from({ length: first }, () => ''), ...text]
      const codes = [...text].map((_, i) => first + i)
      const page = await read(show(hex(codes)), `/Font<</F ${composite('Some', 5)}>>`, [
        fontFile(texts),
      ])
      expect(page.text).toBe('�'.repeat(text.length))
    }
  }
})

it('reads all ten digits in a row, and not the glyphs around them', async () => {
  // The E stands at the place of the slash, and the L at the place of a smaller sign.
  const text = 'HE0123456789CDL'
  const page = await read(
    show(hex([...text].map((_, i) => i + 1))),
    `/Font<</F ${composite('Some', 5)}>>`,
    [fontFile(['', ...text])],
  )
  expect(page.text).toBe('��0123456789���')
})

it('reads a font that counts backwards', async () => {
  const code = (c: string) => 288 - c.charCodeAt(0)
  const place = Array.from({ length: 256 }, () => '')
  for (const c of sentence.replaceAll(' ', '')) place[code(c)] = c
  const page = await read(
    show(hex([...sentence].map((c) => (c === ' ' ? 0 : code(c))))),
    `/Font<</F ${composite('Some', 5)}>>`,
    [fontFile(place)],
  )
  expect(page.text).toBe(sentence)
  // Capitals alone also fit the alphabet in its usual direction. They prove nothing.
  const capitals = 'GHIJKLMNOPQRSTUVXYZ'
  const few = Array.from({ length: 256 }, () => '')
  for (const c of capitals) few[code(c)] = c
  const other = await read(
    show(hex([...capitals].map(code))),
    `/Font<</F ${composite('Some', 5)}>>`,
    [fontFile(few)],
  )
  expect(other.text).toBe('�'.repeat(capitals.length))
})

it('gives no letters for glyphs in the order of their first use', async () => {
  const texts = ['', ...new Set(sentence.replaceAll(' ', ''))]
  const codes = [...sentence].map((c) => (c === ' ' ? 0 : texts.indexOf(c)))
  const page = await read(show(hex(codes)), `/Font<</F ${composite('Some', 5)}>>`, [
    fontFile(texts),
  ])
  // Only the empty glyph is certain. It separates the words.
  expect(page.text).toBe(sentence.replace(/[^ ]/g, '�'))
})

it('finds equal letters in another font of the page', async () => {
  const letters = [...new Set(sentence.replaceAll(' ', ''))]
  const known = ['', ...letters],
    lost = ['', ...letters.toReversed()]
  const map = toUnicode(known.map((c, id) => [id, c.charCodeAt(0) || 32]))
  const code = (texts: readonly string[], text: string) =>
    show(hex([...text].map((c) => (c === ' ' ? 0 : texts.indexOf(c)))), 10, 80, 'G')
  const fonts = `/Font<</F ${composite('Known', 5, '/ToUnicode 7 0 R')}/G ${composite('Lost', 6)}>>`
  const page = await read(
    `${show(hex(known.map((_, id) => id)), 10, 40)} ${code(lost, sentence)}`,
    fonts,
    [fontFile(known), fontFile(lost), map],
  )
  expect(page.text.split('\n')[0]).toBe(sentence)
  expect(page.notes.join()).toContain(
    'Letters of ABCDEF+Lost come from equal letters in another font',
  )
  // Few equal shapes prove nothing. Cyrillic letters can look like Latin ones.
  const other = ['', ...'жлдицфaeocp'].map((c) =>
    strange.includes(c) ? ('#%&@$^'[strange.indexOf(c)] ?? '') : c,
  )
  const mixed = await read(
    `${show(hex(known.map((_, id) => id)), 10, 40)} ${show(hex([1, 2, 3, 4, 5, 6, 7, 8, 9]), 10, 80, 'G')}`,
    fonts,
    [fontFile(known), fontFile(other), map],
  )
  expect(mixed.text.split('\n')[0]).toBe('�'.repeat(9))
})
const strange = 'жлдицф'

/** A Type 3 font with one small program for each letter. */
function type3(texts: readonly string[], name: (code: number) => string, first = 1, object = 5) {
  const programs = texts.map((text) =>
    streamObject(
      '',
      `600 0 d0 ${contours(text)
        .map((part) => `${part.map(([x, y], i) => `${x} ${y} ${i ? 'l' : 'm'}`).join(' ')} h`)
        .join(' ')} f`,
    ),
  )
  const names = texts.map((_, i) => name(first + i))
  const font =
    `/Font<</F<</Subtype/Type3/Name/T1/FontMatrix[.001 0 0 .001 0 0]/FontBBox[0 -300 1000 1000]` +
    `/FirstChar ${first}/LastChar ${first + texts.length - 1}/Widths[${texts.map(() => 600).join(' ')}]` +
    `/Encoding<</Differences[${first}${names.map((n) => `/${n}`).join('')}]>>` +
    `/CharProcs<<${names.map((n, i) => `/${n} ${object + i} 0 R`).join('')}>>>>>>`
  return { font, programs }
}

it('reads Type 3 glyphs from the number in their names', async () => {
  const texts = [...new Set(sentence)].sort()
  const { font, programs } = type3(
    texts.map((c) => c.trim()),
    (i) => `a${texts[i - 1]?.charCodeAt(0)}`,
  )
  const codes = [...sentence].map((c) => texts.indexOf(c) + 1)
  const code = `<${codes.map((n) => n.toString(16).padStart(2, '0')).join('')}>`
  const page = await read(show(code), font, programs)
  expect(page.text).toBe(sentence)
  expect(page.notes.join()).toContain('Letters of T1 come from the glyph order of the font.')
  // The glyphs share the step limit of the page.
  const short = await read(show(code), font, programs, 1_000_000)
  expect(short.text).toContain('�')
  for (const [i, c] of [...short.text].entries()) if (c !== '�') expect(c).toBe(sentence[i])
  // Names that count the glyphs say nothing.
  const other = type3(
    texts.map((c) => c.trim()),
    (i) => `g${i}`,
  )
  expect((await read(show(code), other.font, other.programs)).text).toBe(
    sentence.replace(/[^ ]/g, '�'),
  )
})

it('keeps the page when the search for letters runs out of steps', async () => {
  // Every font has its own glyph programs. The later ones are read after the steps are gone.
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
  const fonts = [0, 1, 2, 3, 4].map((k) => type3(letters, (i) => `g${i}`, 1, 5 + k * 26))
  const dicts = fonts.map(({ font }, k) => `/F${k}${font.slice('/Font<</F'.length, -'>>'.length)}`)
  const page = await read(
    `${fonts.map((_, k) => show('<010203>', 10 + k * 60, 80, `F${k}`)).join(' ')} ${show('(Power)', 10, 10, 'H')}`,
    `/Font<<${dicts.join('')}/H<</Subtype/Type1/BaseFont/Helvetica>>>>`,
    fonts.flatMap(({ programs }) => programs),
    6_000_000,
  )
  // The first alphabet is complete. The other fonts keep unknown letters.
  expect(page.text).toBe('ABC ��� ��� ��� ���\nPower')
})

/** Eight fonts with one font file. Each font needs its own search for letters. */
function crowd(texts: readonly string[]) {
  const fonts = [0, 1, 2, 3, 4, 5, 6, 7]
  const all = hex(texts.flatMap((c, id) => (c ? [id] : [])))
  return {
    code: fonts.map((k) => show(all, 10, 90 - k * 12, `F${k}`)).join(' '),
    resources: `/Font<<${fonts.map((k) => `/F${k} ${composite(`Some${k}`, 5)}`).join('')}>>`,
  }
}
it('stops the search for letters at the step limit of the page', async () => {
  const texts = inOrder(29)
  const { code, resources } = crowd(texts)
  const [first = '', ...rest] = (await read(code, resources, [fontFile(texts)])).text.split('\n')
  expect(first).toBe(texts.join(''))
  expect(rest).toEqual(Array(7).fill(first))
  const short = await read(code, resources, [fontFile(texts)], 1_500_000)
  const lines = short.text.split('\n')
  // The first fonts keep their letters. The later ones are read after the steps are gone.
  expect(lines[0]).toBe(first)
  expect(lines[7]).toBe(first.replace(/./g, '\ufffd'))
})
it('lets a timer cancel the search for letters', async () => {
  const texts = ['', ...new Set(sentence.replaceAll(' ', ''))]
  const { code, resources } = crowd(texts)
  const controller = new AbortController()
  const paper = await openPdfPages(pageFile(code, resources, [fontFile(texts)]), controller)
  // The commands of this short page need one turn. The search takes one for each font.
  let turns = 0
  const due = vi.spyOn(Turns.prototype, 'due', 'get').mockReturnValue(true)
  const next = vi.spyOn(Turns.prototype, 'next').mockImplementation(async () => {
    if (++turns === 5) controller.abort()
    throwIfAborted(controller.signal)
  })
  try {
    await expect(paper.text(1)).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }))
  } finally {
    due.mockRestore()
    next.mockRestore()
  }
})

it('reads bullets and check boxes of symbol fonts', async () => {
  const map = toUnicode([
    [1, 0xf0b7],
    [2, 0xf0fe],
    [3, 0xf0a8],
    [4, 0xf021],
  ])
  const one = (name: string, id: number) =>
    read(show(hex([id])), `/Font<</F ${composite(name, 5, '/ToUnicode 6 0 R')}>>`, [
      fontFile(['', 'O', 'O', 'O', 'O']),
      map,
    ])
  expect(await one('SymbolMT', 1)).toEqual({ text: '•', notes: [] })
  expect(await one('Wingdings-Regular', 2)).toEqual({ text: '☑', notes: [] })
  expect(await one('Wingdings', 3)).toEqual({ text: '☐', notes: [] })
  // A picture without a sign stays unknown, also with a Latin encoding.
  expect((await one('Wingdings', 4)).text).toBe('�')
  const simple = (name: string) =>
    read(show('(l!)'), `/Font<</F<</Subtype/TrueType/BaseFont/${name}/Encoding/WinAnsiEncoding>>>>`)
  expect((await simple('Wingdings')).text).toBe('●�')
  // A copy inside the PDF can keep the codes or count its own from 33.
  const copy = async (code: string, first: number, count: number) =>
    (
      await read(
        show(code),
        '/Font<</F<</Subtype/TrueType/BaseFont/ABCDEF+Wingdings/FirstChar 33/LastChar 35/Widths[600 600 600]' +
          '/FontDescriptor<</Flags 4/FontFile2 5 0 R>>>>>>',
        [
          streamObject(
            '',
            latin1(
              letterFont(
                ['', ...Array<string>(count).fill('O')],
                [[3, 0, first, Array.from({ length: count }, (_, i) => i + 1)]],
              ),
            ),
          ),
        ],
      )
    ).text
  expect(await copy('(l)', 0xf06c, 1)).toBe('●')
  expect(await copy('(l)', 0xf021, 80)).toBe('�')
  expect((await simple('Arial')).text).toBe('l!')
})

it('names the words that a clip can hide', async () => {
  const font = '/Font<</F<</Subtype/Type1/BaseFont/Courier>>>>'
  const clip = (path: string, text = 'power') =>
    read(`${path} W n ${show(`(${text})`, 20, 50)}`, font)
  // The word lies inside of the shape, or the bounds are the shape.
  for (const path of [
    '10 40 m 60 40 l 60 70 l 10 70 l h',
    '10 40 m 60 40 l 60 70 l 10 70 l 10 40 l',
    '10 45 m 10 40 60 40 60 45 c 60 70 l 10 70 l h',
    '10 40 50 30 re 200 40 50 30 re',
  ])
    expect(await clip(path)).toEqual({ text: 'power', notes: [] })
  const cut = await clip('10 40 m 40 40 l 30 70 l 10 70 l h')
  expect(cut.notes).toEqual(['1 × A clip can hide a part of pow. Check the drawing.'])
  // Bounds alone would show a word between two far parts.
  expect((await clip('0 40 10 30 re 200 40 50 30 re')).text).toBe('')
})

it('ends with a picture error or text for damaged fonts', async () => {
  let seed = 7
  const next = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return seed
  }
  const bytes = letterFont(inOrder(29))
  for (let i = 0; i < 25; i++) {
    const data = bytes.slice()
    for (let j = 0; j < 6; j++) data[next() % data.length] = next() % 256
    try {
      const page = await read(show(hex(ids(sentence, 29))), `/Font<</F ${composite('Some', 5)}>>`, [
        streamObject('', latin1(data)),
      ])
      // Damage can lose letters. It must not change them.
      for (const [k, c] of [...page.text].entries())
        if (page.text.length === sentence.length && c !== '�') expect(c).toBe(sentence[k])
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
    }
  }
})

it('draws the codes of a symbolic subset with its own map', async () => {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn']
  const texts = ['', '', ...letters]
  const own = texts.slice(1).map((_, i) => i + 1)
  async function draw(font: string, code: string, bytes: Uint8Array) {
    const paper = await openPdfPages(
      pageFile(`BT /F 20 Tf 10 40 Td ${code} Tj ET`, `/Font<</F ${font}>>`, [
        streamObject('', latin1(bytes)),
      ]),
    )
    const { dataset } = await paper.draw(1)
    const rows: number[] = []
    for await (const { data } of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
      for (const value of data) rows.push(Number(value))
    paper.close()
    return rows
  }
  const simple = (flags: number) =>
    `<</Subtype/TrueType/BaseFont/ABCDEF+Some/FirstChar 1/LastChar 41/Widths[${'600 '.repeat(41)}]` +
    `/Encoding<</BaseEncoding/WinAnsiEncoding/Differences[1/space/${letters.join('/')}]>>` +
    `/FontDescriptor<</Flags ${flags}/FontFile2 5 0 R>>>>`
  const right = await draw(composite('Some', 5), hex([2, 3, 1, 4]), letterFont(texts))
  // The name of code 1 is a space. In another map the space has code 32, which is an e here.
  for (const maps of [
    [
      [1, 0, 1, own],
      [3, 0, 0xf001, own],
    ],
    [[3, 0, 0xf001, own]],
    [[1, 0, 1, own]],
  ] as const)
    expect(await draw(simple(4), '<02030104>', letterFont(texts, maps))).toEqual(right)
  // Without the symbolic flag the names count, not the codes.
  const shuffled = [
    [1, 0, 1, own.toReversed()],
    [3, 1, 65, own.slice(1, 27)],
  ] as const
  expect(await draw(simple(32), '<020304>', letterFont(texts, shuffled))).toEqual(
    await draw(composite('Some', 5), hex([2, 3, 4]), letterFont(texts)),
  )
})

it('checks the original glyph numbers in a Type 1 subset against the outlines', async () => {
  const sample = 'Power23.5mW'
  // Neither the new codes nor the order in CharStrings tells which letter this is.
  const names = [...sample].map((c) => `g${c.charCodeAt(0) - 29}`)
  const font =
    '/Font<</F<</Subtype/Type1/BaseFont/Subset/Encoding<</Differences[65/' +
    names.join('/') +
    ']>>/FontDescriptor<</FontFile 5 0 R/MissingWidth 600>>>>>>'
  const make = (letters: string) => {
    let body = 'xxxx/lenIV -1 def /CharStrings 12 dict begin /.notdef 1 RD \x0e ND\n'
    for (const [i, c] of [...letters].entries()) {
      const ops = [139, 248, 236, 13]
      let x = 0,
        y = 0
      const number = (n: number) =>
        ops.push(255, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255)
      for (const part of contours(c)) {
        for (const [j, [u, v]] of part.entries()) {
          number(u - x)
          number(v - y)
          ops.push(j ? 5 : 21)
          x = u
          y = v
        }
        ops.push(9)
      }
      ops.push(14)
      body += `/${names[i]} ${ops.length} RD ${String.fromCharCode(...ops)} ND\n`
    }
    let key = 55665
    const bytes = Buffer.from(`${body}end closefile`, 'latin1').map((v) => {
      const b = v ^ (key >>> 8)
      key = ((key + b) * 52845 + 22719) & 65535
      return b
    })
    return streamObject('', `%!PS\ncurrentfile eexec\n${latin1(bytes)}`)
  }
  const readSample = (letters: string) => read(show('(ABCDEFGHIJK)'), font, [make(letters)])
  const page = await readSample(sample)
  expect(page.text).toBe(sample)
  expect(page.notes.join()).toContain('glyph order')
  expect((await readSample(sample.replace('3', '8'))).text).not.toContain('3')
})
