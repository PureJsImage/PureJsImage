import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { type Citation, type CiteAnswer, cite, openCitation } from '../src/cite/node.ts'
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
      expect(again.reason).toContain('The words of the citation are not checked.')
    }
    // A page that is only a picture confirms no words either.
    const drawn = pageFile('0 0 1 rg 100 100 300 300 re f', '', [], '', '', '612 792')
    const own = only(await cite(drawn, { region: place }))
    expect((await openCitation(own, { file: drawn })).same).toBe('yes')
    for (const claim of [
      { ...own, find: '23.4' },
      { ...own, regions: own.regions.map((part) => ({ ...part, text: '23.4' })) },
    ])
      expect(await openCitation(claim, { file: drawn })).toMatchObject({
        same: 'unclear',
        reason: expect.stringContaining('This page has no stored words.'),
      })
  })

  it('tells a small difference in the drawing from another picture', async () => {
    const citation = await make(plain)
    const [first] = citation.regions
    if (!first?.pixels) throw new Error('No check')
    const { fingerprint } = first.pixels
    const flip = (digits: string) =>
      [...digits].map((digit) => (15 - Number.parseInt(digit, 16)).toString(16)).join('')
    const other = (fingerprint: string) => ({
      ...citation,
      regions: [{ ...first, pixels: { sha256: '0'.repeat(64), fingerprint } }],
    })
    expect(await openCitation(other(fingerprint), { file: plain })).toMatchObject({
      same: 'yes',
      reason: expect.stringContaining('a little differently'),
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
    expect(same.checks).toEqual({ file: true, words: true, pixels: true, parts: true })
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
