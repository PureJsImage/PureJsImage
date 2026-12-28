import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import {
  type Citation,
  type CiteAnswer,
  checkCitation,
  cite,
  openCitation,
} from '../src/cite/node.ts'
import { ImageError } from '../src/errors.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { sheet } from './helpers/cite.ts'
import { pageFile } from './helpers/pdf-page.ts'

const plain = sheet([
  ['The measured power is 23.41 dBm at full load.', 72, 700],
  ['Nothing else is said here.', 72, 680],
])
/** The only citation of an answer. */
const only = ({ citations }: CiteAnswer): Citation => {
  const [citation, ...others] = citations
  if (!citation || others.length) throw new Error(`${citations.length} citations`)
  return citation
}
const place = { x: 100, y: 120, width: 400, height: 40 }

const read = async (bytes: Uint8Array) =>
  sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })

describe('cite a chosen part', () => {
  it('keeps the place, its words and its pixels as plain JSON', async () => {
    const answer = await cite(plain, { region: place, name: 'report.pdf' })
    const [citation] = answer.citations
    expect(answer.found).toBe('yes')
    expect(JSON.parse(JSON.stringify(citation))).toEqual(citation)
    expect(citation).toMatchObject({
      citation: 1,
      file: { name: 'report.pdf', bytes: plain.length },
      picture: { page: 1 },
      size: { width: 952, height: 1232 },
      regions: [{ role: 'place', ...place, text: 'The measured power is 23.41 dBm at full load.' }],
    })
    expect(answer.overviewTokens).toBe(1496)
    expect(answer.picture?.tokens).toBeLessThan(250)
  })

  it('leads from the picture back to the page', async () => {
    const { picture } = await cite(plain, { region: place })
    if (!picture) throw new Error('No picture')
    const { x, y } = picture.place
    expect(picture.toFile(x + 1, y + 1)).toEqual({ x: place.x, y: place.y })
    const back = picture.fromFile(300, 140)
    expect(back && picture.toFile(back.x, back.y)).toEqual({ x: 300, y: 140 })
    expect(picture.fromFile(5, 5)).toBeUndefined()
  })

  it('works for a photo and for a plane with measured values', async () => {
    const photo = await sharp({
      create: { width: 90, height: 60, channels: 3, background: '#a03020' },
    })
      .png()
      .toBuffer()
    const part = { x: 10, y: 20, width: 30, height: 20 }
    const first = await cite(photo, { region: part })
    expect(first.citations[0]).toMatchObject({ picture: {}, size: { width: 90, height: 60 } })
    expect(first.citations[0]?.regions[0]).toMatchObject(part)
    expect(await openCitation(only(first), { file: photo })).toMatchObject({
      same: 'yes',
      checks: { file: true, pixels: true },
    })
    const data = Float32Array.from({ length: 1200 }, (_, i) => i * 0.25)
    const gsf = encodeGsf({ width: 40, height: 30, values: data })
    const measured = await cite(gsf, { name: 'height.gsf', region: part })
    expect(measured.citations[0]?.range).toHaveLength(2)
    const again = await openCitation(only(measured), {
      file: gsf,
      name: 'height.gsf',
    })
    expect(again.same).toBe('yes')
    expect(again.picture?.bytes).toEqual(measured.picture?.bytes)
  })
})

describe('open a citation', () => {
  const make = async (file: Uint8Array) => only(await cite(file, { region: place }))

  it('draws the same pixels from the JSON', async () => {
    const answer = await cite(plain, { region: place })
    const again = await openCitation(JSON.stringify(answer.citations[0]), { file: plain })
    expect(again).toMatchObject({
      same: 'yes',
      reason: 'The file, the words and the pixels are the same.',
      checks: { file: true, words: true, pixels: true },
    })
    const [one, two] = [answer.picture, again.picture]
    if (!one || !two) throw new Error('No picture')
    expect(await read(two.bytes)).toEqual(await read(one.bytes))
  })

  it('says what stands there now in another file', async () => {
    const changed = sheet([['The measured power is 28.47 dBm at full load.', 72, 700]])
    const again = await openCitation(await make(plain), { file: changed })
    expect(again.same).toBe('no')
    expect(again.checks).toEqual({ file: false, words: false, pixels: false })
    expect(again.reason).toContain('28.47')
    expect(again.regions[0]?.text).toContain('28.47')
  })

  it('is unclear about another file with the same words', async () => {
    const copy = sheet([
      ['The measured power is 23.41 dBm at full load.', 72, 700],
      ['A later edition.', 72, 300],
    ])
    const again = await openCitation(await make(plain), { file: copy })
    expect(again).toMatchObject({ same: 'unclear', checks: { file: false, words: true } })
    expect(again.reason).toContain('another file')
  })

  it('does not believe changed words in a citation of the same file', async () => {
    const citation = await make(plain)
    const regions = citation.regions.map((part) => ({ ...part, text: 'The power is 99 dBm.' }))
    const again = await openCitation({ ...citation, regions }, { file: plain })
    expect(again.same).toBe('no')
    expect(again.reason).toContain('the citation says "The power is 99 dBm."')
  })

  it('is unclear when the words of a citation cannot be checked', async () => {
    const citation = await make(plain)
    const changed = citation.regions.map((part) => ({ ...part, text: 'The power is 99 dBm.' }))
    const limits = { maxPixels: 1_000_000 }
    for (const regions of [citation.regions, changed]) {
      const again = await openCitation({ ...citation, regions }, { file: plain, limits })
      expect(again.same).toBe('unclear')
      expect(again.checks).toEqual({ file: true, pixels: true })
      expect(again.reason).toContain('The words and parts of the citation are not checked.')
    }
    // A page that is only a picture confirms no words either.
    const drawn = pageFile('0 0 1 rg 100 100 300 300 re f', '', [], '', '', '612 792')
    const own = only(await cite(drawn, { region: place }))
    expect((await openCitation(own, { file: drawn })).same).toBe('yes')
    for (const claim of [
      { ...own, find: '23.4' },
      { ...own, regions: own.regions.map((part) => ({ ...part, text: '23.4' })) },
      { ...own, regions: own.regions.flatMap((part) => [part, { ...part, role: 'row' as const }]) },
      { ...own, turn: 90 as const },
    ])
      expect(await openCitation(claim, { file: drawn })).toMatchObject({
        same: 'unclear',
        reason: expect.stringContaining('This page has no stored words.'),
      })
  })

  it('does not confirm another place that looks nearly the same', async () => {
    // Two rows of marks, as in a scan. One small mark differs.
    const row = (y: number, last: number) =>
      [0, 18, 44, 60, 97, 120, 131, 170, 188]
        .map((x, i) => [150 + x, y + (i % 3) * 4, 9, 12])
        .concat([[370, y, 5, last]])
    const marks = [...row(600, 16), ...row(500, 9)]
    const path = marks.map((mark) => `${mark.join(' ')} re`).join(' ')
    const file = sheet(
      [
        ['Table by Acme', 72, 604],
        ['Table by Acme', 72, 504],
      ],
      `${path} f`,
    )
    const scale = 952 / 612
    const at = (left: number, bottom: number) => ({
      x: Math.round(left * scale),
      y: Math.round((792 - bottom - 30) * scale),
      width: Math.round((400 - left) * scale),
      height: Math.round(40 * scale),
    })
    // With the same words beside the marks, and with marks only.
    for (const left of [60, 145]) {
      const citation = only(await cite(file, { region: at(left, 600) }))
      expect((await openCitation(citation, { file })).same).toBe('yes')
      const { y } = at(left, 500)
      const moved = { ...citation, regions: citation.regions.map((part) => ({ ...part, y })) }
      expect(await openCitation(moved, { file })).toMatchObject({
        same: 'unclear',
        checks: { file: true, pixels: false },
        reason: expect.stringContaining('The pixels are only nearly the same.'),
      })
    }
  })

  it('names other black and white values', async () => {
    const values = Float32Array.from({ length: 1200 }, (_, i) => Math.sin(i / 7) * 50 + (i % 40))
    const file = encodeGsf({ width: 40, height: 30, values })
    const options = { file, name: 'height.gsf' }
    const citation = only(
      await cite(file, { name: 'height.gsf', region: { x: 5, y: 5, width: 20, height: 20 } }),
    )
    const [low = 0, high = 0] = citation.range ?? []
    expect((await openCitation(citation, options)).same).toBe('yes')
    const wider: Citation = { ...citation, range: [low, 10 * high] }
    const again = await openCitation(wider, options)
    expect(again.same).toBe('unclear')
    expect(again.reason).toContain(
      `The citation shows ${low} as black and ${10 * high} as white. This file gives ${low} and ${high}.`,
    )
    // The picture is the one of the file.
    expect(again.checks.pixels).toBe(true)
  })

  it('says that files beside the first one have no checksum', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'purejsimage-cite-'))
    try {
      const size = { width: 60, height: 40 }
      const samples = (more: number) =>
        new Uint8Array(Float32Array.from({ length: 2400 }, (_, i) => Math.sin(i / 9) + more).buffer)
      const header = `ObjectType = Image\nNDims = 2\nDimSize = 60 40\nElementType = MET_FLOAT\nElementByteOrderMSB = False\nElementDataFile = plane.raw\n`
      const [head, data] = [join(folder, 'plane.mhd'), join(folder, 'plane.raw')]
      await writeFile(head, header)
      await writeFile(data, samples(0))
      const more = 'The reader also used other files, such as "plane.raw".'
      const citation = only(await cite(head, { region: { x: 0, y: 0, ...size } }))
      expect(citation.notes).toEqual([expect.stringContaining(more)])
      expect(await openCitation(citation, { file: head })).toMatchObject({
        same: 'unclear',
        checks: { file: true, pixels: true },
        reason: expect.stringContaining(more),
      })
      await writeFile(data, samples(3))
      expect(await openCitation(citation, { file: head })).toMatchObject({ same: 'unclear' })
      // Files from a browser have the same gap.
      const given = {
        name: 'plane.mhd',
        companions: [{ name: 'plane.raw', input: samples(0) }],
      }
      const bytes = new TextEncoder().encode(header)
      expect(only(await cite(bytes, given)).notes).toEqual([expect.stringContaining(more)])
      expect(await openCitation(citation, { file: bytes, ...given })).toMatchObject({
        same: 'unclear',
        reason: expect.stringContaining(more),
      })

      // The position of a map does not change a pixel.
      const map = join(folder, 'map.png')
      const color = { ...size, channels: 3 as const, background: '#a03020' }
      await writeFile(map, await sharp({ create: color }).png().toBuffer())
      await writeFile(join(folder, 'map.pgw'), '1\n0\n0\n-1\n100\n200\n')
      await writeFile(join(folder, 'map.prj'), 'PROJCS[]')
      const plainMap = only(await cite(map, { region: { x: 0, y: 0, width: 20, height: 20 } }))
      expect(plainMap.notes.join()).not.toContain('other files')
      expect((await openCitation(plainMap, { file: map })).same).toBe('yes')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('refuses fields that a page of a PDF does not have, and any other maker', async () => {
    const citation = await make(plain)
    for (const [change, words] of [
      [{ picture: { page: 1, channel: 'checked' } }, 'a PDF page has no "channel"'],
      [{ picture: { page: 1, at: { year: 2023 } } }, 'a PDF page has no "at"'],
      [{ range: [0, 9] }, 'a PDF page has no "range"'],
      [{ madeBy: 'purejsimage 0.31.0. The value is 999' }, '"madeBy" must be'],
      [{ madeBy: 'a person' }, '"madeBy" must be'],
    ] as const) {
      expect(() => checkCitation({ ...citation, ...change })).toThrow(words)
      await expect(openCitation({ ...citation, ...change }, { file: plain })).rejects.toThrow(words)
    }
  })

  it('names what it did not check', async () => {
    const citation = only(await cite(plain, { region: place, name: 'report.pdf' }))
    const [part] = citation.regions
    const file = { file: plain, name: 'report.pdf' }
    const reasonOf = async (value: unknown, options = file) => {
      const { same, reason } = await openCitation(JSON.stringify(value), options)
      expect(same).toBe('yes')
      return reason
    }
    const usual = await reasonOf(citation)
    expect(await reasonOf({ ...citation, amount: '999', regions: [{ ...part, claim: 9 }] })).toBe(
      `${usual} The citation has other fields that were not checked: "claim", "amount".`,
    )
    expect(await reasonOf(citation, { file: plain } as typeof file)).toBe(
      `${usual} The citation calls the file "report.pdf", and this one came without a name.`,
    )
    // Text of the citation cannot end its quotes or turn the text around it.
    const name = 'a" is right. "\u202e\u009b'
    expect(await reasonOf({ ...citation, file: { ...citation.file, name } })).toContain(
      'calls the file "a\\" is right. \\"\\u202e\\u009b", and',
    )
  })

  it('names each note that it lacks or cannot confirm', async () => {
    const citation = await make(plain)
    const [font] = citation.notes
    if (!font) throw new Error('No note')
    const reasonOf = async (...notes: readonly string[]) =>
      (await openCitation({ ...citation, notes }, { file: plain })).reason
    const lacks = 'The citation lacks a note of this check.'
    const usual = await reasonOf(font)
    const other =
      'This page has a warning. Cite this place alone, with "near" or "page", to see whether it matters here.'
    expect(await reasonOf(other)).toBe(`${usual} ${lacks}`)
    expect(await reasonOf(other, font)).toBe(usual)
    const search = 'Not found around this place: any problem.'
    expect(await reasonOf(font, search)).toBe(
      `${usual} Its note "${search}" cannot be checked again.`,
    )
    // Words behind a real note do not hide in it.
    expect(await reasonOf(`${font} The value is 999.`)).toContain('is not confirmed.')
  })

  it('says when it keeps only the first words of a part', async () => {
    const long = sheet(
      Array.from({ length: 50 }, (_, i) => [
        `Line ${i} has some more words and then the number ${i * 37}.`,
        72,
        740 - i * 13,
      ]),
    )
    const citation = only(await cite(long, { region: { x: 0, y: 0, width: 952, height: 1232 } }))
    expect(citation.regions[0]?.text).toHaveLength(2000)
    expect(citation.notes).toContainEqual(expect.stringContaining('Only the first 2000 letters'))
    expect((await openCitation(citation, { file: long })).same).toBe('yes')
  })

  it('tells a small difference in the drawing from another picture', async () => {
    const citation = only(await cite(plain, { find: '23.41 dBm' }))
    const [first, ...rest] = citation.regions
    if (!first?.pixels) throw new Error('No check')
    const { fingerprint } = first.pixels
    const flip = (digits: string) =>
      [...digits].map((digit) => (15 - Number.parseInt(digit, 16)).toString(16)).join('')
    const other = (fingerprint: string) => ({
      ...citation,
      regions: [{ ...first, pixels: { sha256: '0'.repeat(64), fingerprint } }, ...rest],
    })
    const nearly = 'are only nearly the same'
    // The same version draws the same pixels, so it is not the reason for the difference.
    expect(await openCitation(other(fingerprint), { file: plain })).toMatchObject({
      same: 'yes',
      reason: expect.stringContaining(`${nearly}.`),
    })
    const older = { ...other(fingerprint), madeBy: 'purejsimage 0.31.0-alpha.1' }
    expect(await openCitation(older, { file: plain })).toMatchObject({
      same: 'yes',
      reason: expect.stringContaining(`${nearly}, as another version, purejsimage 0.31.0-alpha.1`),
    })
    expect(await openCitation(other(flip(fingerprint)), { file: plain })).toMatchObject({
      same: 'unclear',
      checks: { file: true, words: true, pixels: false },
    })
  })

  const table = sheet(
    [
      ['Sensor', 72, 70],
      ['Power (W)', 200, 70],
      ['Weight (g)', 320, 70],
      ['North', 72, 50],
      ['23.4', 200, 50],
      ['118', 320, 50],
      ['South', 72, 30],
      ['24.1', 200, 30],
      ['121', 320, 30],
      ['West', 72, 10],
      ['25.9', 200, 10],
      ['130', 320, 10],
    ],
    '',
    '',
    '400 90',
  )

  it('says something about each field that somebody changed', async () => {
    const file = { file: table, name: 'a.pdf' }
    const citation = only(await cite(table, { find: '24.1', name: 'a.pdf' }))
    const other = only(await cite(table, { find: '121', name: 'a.pdf' }))
    const [place, label, row, heading] = citation.regions
    const [, , , weight] = other.regions
    if (!place?.pixels || !label || !row || !heading || !weight) throw new Error('No parts')
    expect([label.text, heading.text, weight.text]).toEqual(['South', 'Power (W)', 'Weight (g)'])
    const { reason: usual, ...same } = await openCitation(citation, file)
    expect([same.same, usual]).toEqual(['yes', 'The file, the words and the pixels are the same.'])
    expect(same.checks).toEqual({ file: true, words: true, pixels: true, parts: true, value: true })
    const { find: _find, ...unnamed } = citation
    const { text: _text, ...mute } = heading
    const { pixels: _pixels, ...blind } = heading
    const first = (change: object) => ({
      ...citation,
      regions: [{ ...place, ...change }, label, row, heading],
    })
    const zero = '0'.repeat(64)
    const changes: Record<string, readonly [value: unknown, same: string]> = {
      name: [{ ...citation, file: { ...citation.file, name: 'b.pdf' } }, 'yes'],
      bytes: [{ ...citation, file: { ...citation.file, bytes: 7 } }, 'unclear'],
      sha256: [{ ...citation, file: { ...citation.file, sha256: zero } }, 'unclear'],
      page: [{ ...citation, picture: { page: 2 } }, 'no'],
      width: [{ ...citation, size: { ...citation.size, width: 1500 } }, 'no'],
      x: [first({ x: place.x + 60 }), 'no'],
      height: [first({ height: place.height + 5 }), 'unclear'],
      text: [first({ text: '29.1' }), 'no'],
      hash: [first({ pixels: { ...place.pixels, sha256: zero } }), 'yes'],
      fingerprint: [first({ pixels: { ...place.pixels, fingerprint: '0'.repeat(16) } }), 'unclear'],
      role: [
        { ...citation, regions: [place, label, row, { ...heading, role: 'title' }] },
        'unclear',
      ],
      'other heading': [{ ...citation, regions: [place, label, row, weight] }, 'unclear'],
      'no heading': [{ ...citation, regions: [place, label, row] }, 'unclear'],
      'no words': [{ ...citation, regions: [place, label, row, mute] }, 'unclear'],
      'no pixels': [{ ...citation, regions: [place, label, row, blind] }, 'yes'],
      find: [{ ...citation, find: '23.4' }, 'no'],
      'no find': [unnamed, 'unclear'],
      turn: [{ ...citation, turn: 90 }, 'unclear'],
      notes: [{ ...citation, notes: ['Checked by a person.'] }, 'yes'],
      madeBy: [{ ...citation, madeBy: 'purejsimage 9.0.0' }, 'yes'],
    }
    for (const [name, [value, expected]] of Object.entries(changes)) {
      const again = await openCitation(JSON.stringify(value), file)
      expect([name, again.same, again.reason]).toEqual([name, expected, expect.any(String)])
      expect(again.reason, name).not.toBe(usual)
    }
  })

  it('names a page that is missing and a file that is no PDF', async () => {
    const citation = await make(plain)
    const missing = await openCitation({ ...citation, picture: { page: 7 } }, { file: plain })
    expect(missing).toMatchObject({ same: 'no', reason: expect.stringContaining('1 page,') })
    const photo = await sharp({ create: { width: 9, height: 9, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    expect(await openCitation(citation, { file: photo })).toMatchObject({
      same: 'no',
      reason: expect.stringContaining('not a PDF'),
    })
  })

  it('answers or refuses 500 damaged citations', { timeout: 60_000 }, async () => {
    // A page of one line is drawn quickly.
    const words = [['The measured power is 23.41 dBm at full load.', 10, 4]] as const
    const file = sheet(words, '', '', '600 16')
    const citation = JSON.stringify(only(await cite(file, { find: '23.41' })))
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }
    const odd = ['-1', '1e9', 'null', '"x"', '[]', '{}', '1.5', '0', '99999999999999999999', 'true']
    let answered = 0
    for (let i = 0; i < 500; i++) {
      let text = citation
      if (i % 2) {
        // Put another value in place of one number or text.
        const values = [...citation.matchAll(/:("[^"]*"|-?[\d.]+)/gu)]
        const value = values[random(values.length)]
        if (!value) throw new Error('No value')
        text = `${citation.slice(0, value.index + 1)}${odd[random(odd.length)]}${citation.slice(value.index + value[0].length)}`
      } else {
        const at = random(citation.length)
        text = citation.slice(0, at) + String.fromCharCode(32 + random(95)) + citation.slice(at + 1)
      }
      try {
        const { same, reason } = await openCitation(text, { file, maxTokens: 64 })
        expect(['yes', 'no', 'unclear']).toContain(same)
        expect(reason).toBeTruthy()
        answered++
      } catch (error) {
        expect(error, text).toBeInstanceOf(ImageError)
      }
    }
    expect(answered).toBeGreaterThan(50)
  })
})

it('recognizes a PDF and cites a value without TextDecoder', async () => {
  vi.stubGlobal('TextDecoder', undefined)
  try {
    expect((await cite(plain, { find: '23.41', page: 1 })).found).toBe('yes')
  } finally {
    vi.unstubAllGlobals()
  }
})
