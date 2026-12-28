import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { findChanges } from '../src/changes/index.ts'
import { cite, openCitation } from '../src/cite/index.ts'
import { turnedBack } from '../src/cite/turn.ts'
import { runCommand } from '../src/command/index.ts'
import { ImageError } from '../src/errors.ts'
import { openPdfPages, type PageToRead, type ReadWords } from '../src/pdf-pages/index.ts'
import { sheet } from './helpers/cite.ts'
import { streamObject } from './helpers/pdf.ts'
import { pageFile } from './helpers/pdf-page.ts'
import { readerOf, scanOf } from './helpers/scan.ts'

const fans = (high: string, more = '') =>
  sheet(
    [
      [more, 20, 20],
      ['Fan', 20, 100],
      ['Power', 120, 100],
      ['Low', 20, 80],
      ['17.9', 120, 80],
      ['High', 20, 60],
      [high, 120, 60],
    ],
    '',
    '',
    '200 130',
  )
const typed = fans('23.4')
const reader = readerOf(typed)
let scan: Uint8Array
beforeAll(async () => {
  scan = await scanOf(typed)
})

/** A page of 600 points with one gray picture on all of it. */
const pictureFile = (side: number, data: Uint8Array, more = '') =>
  pageFile(
    `q 600 0 0 600 0 0 cm /X Do Q ${more}`,
    '/XObject<</X 5 0 R>>',
    [
      streamObject(
        `/Type/XObject/Subtype/Image/Width ${side}/Height ${side}/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode`,
        Buffer.from(data).toString('latin1'),
      ),
    ],
    '',
    '',
    '600 600',
  )

const textOf = async (file: Uint8Array, words: ReadWords, more = {}) => {
  const paper = await openPdfPages(file, { words, ...more })
  try {
    return await paper.text(1, { width: 400 })
  } finally {
    paper.close()
  }
}

describe('words of a page that stores none', () => {
  it('come from the function of the application, at the places of the stored ones', async () => {
    const seen: PageToRead[] = []
    const paper = await openPdfPages(scan, {
      words(page) {
        seen.push(page)
        return reader(page)
      },
    })
    const read = await paper.text(1, { width: 400 })
    const real = await openPdfPages(typed)
    const stored = await real.text(1, { width: 400 })
    real.close()
    expect(read.lines.map((line) => line.map(([text]) => text))).toEqual(
      stored.lines.map((line) => line.map(([text]) => text)),
    )
    for (const [i, [, ...box]] of read.lines.flat().entries())
      for (const [n, side] of box.entries())
        expect(Math.abs(side - Number(stored.lines.flat()[i]?.[n + 1]))).toBeLessThanOrEqual(3)
    expect(read).toMatchObject({
      readBy: 'reader 1.0',
      confidence: [
        [0.95, 0.95],
        [0.95, 0.95],
        [0.95, 0.95],
      ],
      notes: [
        'reader 1.0 read these words from the picture. Some can be wrong or missing. Compare them with the picture.',
      ],
    })
    const part = await paper.text(1, {
      width: 400,
      region: { x: 220, y: 100, width: 180, height: 60 },
    })
    expect(part.lines.flat().map(([text]) => text)).toEqual(['17.9', '23.4'])
    // One question for the page, with all that a program needs.
    expect(seen).toHaveLength(1)
    const [{ bytes, signal, ...facts } = { bytes: new Uint8Array(), signal: undefined }] = seen
    expect(facts).toEqual({ width: 833, height: 542, page: 1, dpi: expect.closeTo(300, 0) })
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(await sharp(bytes).metadata()).toMatchObject({
      format: 'png',
      width: 833,
      height: 542,
      channels: 1,
    })
    paper.close()
  })

  it('are read from the same picture in a browser without CompressionStream', async () => {
    const pictures: PageToRead[] = []
    const keep: ReadWords = (page) => {
      pictures.push(page)
      return { by: 'nobody', words: [] }
    }
    await textOf(scan, keep)
    vi.stubGlobal('CompressionStream', undefined)
    await textOf(scan, keep)
    vi.unstubAllGlobals()
    const [first, second] = await Promise.all(
      pictures.map(async ({ bytes }) => sharp(bytes).raw().toBuffer({ resolveWithObject: true })),
    )
    expect(second?.data.equals(first?.data ?? Buffer.alloc(0))).toBe(true)
    // Paper is white and the letters are dark.
    const { channels } = await sharp(pictures[0]?.bytes).stats()
    expect(channels[0]?.mean).toBeGreaterThan(240)
    expect(channels[0]?.min).toBeLessThan(40)
  })

  it.each([90, 180, 270] as const)(
    'keep their rows when the page is turned by %i',
    async (turn) => {
      const long = fans('23.4', 'Two fans were measured again in May')
      const turned = await scanOf(long, '', turn)
      const { width, height } =
        turn === 180 ? { width: 833, height: 542 } : { width: 542, height: 833 }
      const words: ReadWords = async (page) => {
        const { by, words } = await readerOf(long)({ ...page, width: 833 })
        return {
          by,
          words: words.map((word) => ({
            ...word,
            ...turnedBack(word, { width, height }, turn === 90 ? 270 : turn === 270 ? 90 : 180),
          })),
        }
      }
      const { found, citations, reason } = await cite(turned, { find: '23.4', words })
      expect([found, reason]).toEqual(['yes', expect.stringContaining('in the row "High"')])
      const parts = citations[0]?.regions.map(({ role, text }) => `${role} ${text}`)
      expect(parts).toEqual(expect.arrayContaining(['place 23.4', 'label High', 'heading Power']))
    },
  )

  it('are read at 300 dpi from a 600 dpi gray scan', async () => {
    const side = 5000
    const gray = new Uint8Array(side * side).fill(255)
    gray.fill(0, side * 1000, side * 1100)
    const seen: number[] = []
    const { notes } = await textOf(pictureFile(side, deflateSync(gray, { level: 1 })), (page) => {
      seen.push(page.width, page.dpi)
      return { by: 'reader 1.0', words: [{ text: 'line', x: 100, y: 490, width: 100, height: 62 }] }
    })
    expect(seen).toEqual([2500, expect.closeTo(300, 0)])
    expect(notes).toHaveLength(1)
  })

  it('come with a note when a picture on the page could not be drawn', async () => {
    const damaged = pictureFile(10, Buffer.from('no data'), '0 0 20 20 re f')
    const { notes } = await textOf(damaged, () => ({ by: 'reader 1.0', words: [] }))
    expect(notes).toContain(
      'A picture on this page could not be drawn, so its words are missing here.',
    )
  })

  it('are not asked for where words are stored or the page is blank', async () => {
    const words = vi.fn(reader)
    expect((await textOf(typed, words)).lines).toHaveLength(3)
    expect((await textOf(sheet([], '', '', '200 130'), words)).lines).toEqual([])
    expect(words).not.toHaveBeenCalled()
  })

  it('replace poor invisible words only when the caller says so', async () => {
    const poor = await scanOf(typed, '/F 10 Tf 1 0 0 1 120 60 Tm (Z34) Tj')
    const words = vi.fn(reader)
    const kept = await textOf(poor, words)
    expect(kept.lines.flat().map(([text]) => text)).toEqual(['Z34'])
    expect(kept.notes.join()).toContain('Invisible text can contain OCR errors')
    expect(words).not.toHaveBeenCalled()
    const read = await textOf(poor, words, { hiddenWords: 'replace' })
    expect(read.lines.flat().map(([text]) => text)).toContain('23.4')
    expect(read.readBy).toBe('reader 1.0')
    const answer = { find: '23.4', words, hiddenWords: 'replace' } as const
    expect((await cite(poor, answer)).found).toBe('yes')
    await expect(textOf(typed, words, { hiddenWords: 'all' })).rejects.toThrow('Use "replace"')
  })

  it('follow a page that was not straight, and split a line that came as one piece', async () => {
    const lines = [
      'The power of each fan was',
      'read in a room with still',
      'air at a load of 23.4 dB',
    ]
    const turned = sheet(
      lines.map((line, i) => [line, 20, 90 - 12 * i]),
      '.9986 .0523 -.0523 .9986 0 0 cm',
      '',
      '200 130',
    )
    const page = await textOf(await scanOf(turned), readerOf(turned))
    expect(page.lines.map((line) => line.map(([text]) => text).join(' '))).toEqual(lines)
    const whole = await textOf(scan, async (page) => {
      const { words } = await reader(page)
      const [first, second] = words
      if (!first || !second) throw new Error('No words')
      const width = second.x + second.width - first.x
      return { by: 'reader', words: [{ ...first, text: 'Fan          Power', width }] }
    })
    expect(whole.lines.flat().map(([word]) => word)).toEqual(['Fan', 'Power'])
    expect(whole.confidence?.flat()).toEqual([0.95, 0.95])
  })
})

describe('an answer from words of a picture', () => {
  const found = async (words: ReadWords, find = '23.4') => cite(scan, { find, words })

  it('names the reader in the notes', async () => {
    const answer = await found(reader)
    expect(answer).toMatchObject({ found: 'yes', pagesWithoutWords: [] })
    const [citation] = answer.citations
    expect(citation?.regions.map(({ role, text }) => [role, text])).toEqual([
      ['place', '23.4'],
      ['label', 'High'],
      ['row', 'High 23.4'],
      ['heading', 'Power'],
    ])
    expect(citation?.notes).toContain(
      'reader 1.0 read these words from the picture. Some can be wrong or missing. Compare them with the picture.',
    )
  })

  it('is unclear when the reader is not sure, or when the picture shows a lost point', async () => {
    const unsure = await found(readerOf(typed, (word) => ({ ...word, confidence: 0.79 })))
    expect(unsure.found).toBe('unclear')
    expect(unsure.reason).toContain('reader 1.0 is not sure about "23.4". Look at the picture.')
    const label = await found(
      readerOf(typed, (word) => (word.text === 'High' ? { ...word, confidence: 0.4 } : word)),
    )
    expect(label.found).toBe('yes')
    expect(label.citations[0]?.notes).toContain('reader 1.0 is not sure about "High".')
    const lost = readerOf(typed, (word) => ({ ...word, text: word.text.replace('.', '') }))
    expect((await found(lost, '234')).found).toBe('unclear')
    // A reader that gives no confidence is only doubted where the picture says so.
    const plain = readerOf(typed, ({ confidence: _, ...word }) => word)
    expect((await found(plain)).found).toBe('yes')
  })

  it.each([
    ['-23.4', '23.4', 0.17],
    ['.394', '394', 0.17],
    ['.394', '394', 0],
    ['123.4', '23.4', 0.24],
  ])('is unclear when %s was read as %s', async (printed, read, part) => {
    const file = fans(printed)
    const words = readerOf(file, (word) =>
      word.text === printed
        ? { ...word, text: read, x: word.x + part * word.width, width: (1 - part) * word.width }
        : word,
    )
    const { found, reason } = await cite(await scanOf(file), { find: read, words })
    expect([found, reason]).toEqual([
      'unclear',
      expect.stringContaining(`not sure about "${read}"`),
    ])
  })

  it('is found by the names of its row and column, and in doubt when a number is', async () => {
    const asked = async (words: ReadWords, row = 'High') =>
      cite(scan, { row, heading: 'Power', words })
    const sure = await asked(reader)
    expect(sure.found).toBe('yes')
    expect(sure.reason).toContain('"23.4"')
    const with4 = (text: string, as = text) =>
      readerOf(typed, (word) =>
        word.text === text ? { ...word, text: as, confidence: 0.4 } : word,
      )
    const note = (text: string) => `reader 1.0 is not sure about "${text}".`
    const value = await asked(with4('23.4'))
    expect(value.found).toBe('unclear')
    expect(value.reason).toContain(`${note('23.4')} Look at the picture.`)
    // A letter that was read wrong hardly makes another name. A digit does.
    const letters = await asked(with4('High'))
    expect(letters.found).toBe('yes')
    expect(letters.citations[0]?.notes).toContain(note('High'))
    const digits = await asked(with4('High', 'S-101'), 'S-101')
    expect(digits.found).toBe('unclear')
    expect(digits.reason).toContain(`${note('S-101')} Look at the picture.`)
    // The reader did not see the value.
    const missed = async (page: PageToRead) => {
      const { by, words } = await reader(page)
      return { by, words: words.filter(({ text }) => text !== '23.4') }
    }
    const without = await asked(missed)
    expect(without.found).toBe('unclear')
    expect(without.reason).toContain('reader 1.0 can miss a word')
    const other = await cite(scan, { row: 'Middle', heading: 'Power', words: reader })
    expect(other.found).toBe('unclear')
  })

  it('has no lines of a table, which a reader can take for letters', async () => {
    const words = async (page: PageToRead) => {
      const { by, words: all } = await reader(page)
      const lines = all.map((word) => ({ ...word, text: '|', x: word.x + word.width, width: 2 }))
      return { by, words: all.flatMap((word, i) => [word, lines[i] ?? word]) }
    }
    expect((await textOf(scan, words)).lines).toEqual((await textOf(scan, reader)).lines)
  })

  it('stops looking beside words when narrow and high boxes make that slow', async () => {
    const { confidence = [] } = await textOf(scan, async (page) => {
      const { by, words } = await reader(page)
      const { x = 0, y = 0 } = words.find(({ text }) => text === '23.4') ?? {}
      const high = { x, y: y - 30, width: 2, height: 90, confidence: 0.95 }
      return { by, words: Array.from({ length: 300 }, (_, i) => ({ ...high, text: `${100 + i}` })) }
    })
    const all = confidence.flat().map(Number)
    expect([all.length, Math.max(...all), all.filter((one) => one === 0.5).length > 100]).toEqual([
      300,
      0.95,
      true,
    ])
  })

  it('sees a lost digit at the start of a row', async () => {
    const rows = [
      ['3200', 60, 100],
      ['1300', 60, 60],
    ] as const
    const file = sheet(rows, '', '', '200 130')
    const words = readerOf(file, (word) =>
      word.text === '1300'
        ? { ...word, text: '300', x: word.x + 0.25 * word.width, width: 0.75 * word.width }
        : word,
    )
    const scan = await scanOf(file)
    expect((await cite(scan, { find: '300', words })).found).toBe('unclear')
    expect((await cite(scan, { find: '3200', words })).found).toBe('yes')
  })

  it('does not take a part of a number that is written with a space', async () => {
    const file = fans('48 816')
    const one = await scanOf(file)
    const pages = { words: readerOf(file) }
    expect((await cite(one, { find: '48', ...pages })).citations).toEqual([])
    expect((await cite(one, { find: '48816', ...pages })).found).toBe('yes')
  })

  it('is unclear for one digit, which the reader often misses in other places', async () => {
    const file = fans('7')
    const pages = { words: readerOf(file) }
    const one = await scanOf(file)
    const { found, reason } = await cite(one, { find: '7', ...pages })
    expect([found, reason]).toEqual(['unclear', expect.stringContaining('Set "near" to words')])
    expect((await cite(one, { find: '7', near: 'High', ...pages })).found).toBe('yes')
  })

  it('does not ask for a reader that is there', async () => {
    const nothing: ReadWords = () => ({ by: 'reader 1.0', words: [] })
    const unread = await cite(scan, { find: '23.4', words: nothing })
    expect([unread.found, unread.pagesWithoutWords]).toEqual(['unclear', []])
    expect(unread.reason).toContain('reader 1.0 read the words of page 1 from the picture')
    const blank = await cite(sheet([], '', '', '200 130'), { find: '23.4', words: nothing })
    expect([blank.found, blank.pagesWithoutWords]).toEqual(['no', []])
    for (const { reason } of [unread, blank]) expect(reason).not.toContain('"words"')
  })

  it('is never no, because a reader can miss a word', async () => {
    const answer = await found(reader, '99.5')
    expect(answer.found).toBe('unclear')
    expect(answer.reason).toContain('reader 1.0 read the words of page 1 from the picture')
    const without = await cite(scan, { find: '23.4' })
    expect(without).toMatchObject({ found: 'no', pagesWithoutWords: [1] })
    expect(without.reason).toContain('or set "words" to read it.')
  })

  it('opens again with the same function, and says what was not checked without it', async () => {
    const { citations } = await found(reader)
    const text = JSON.stringify(citations[0])
    expect(await openCitation(text, { file: scan, words: reader })).toMatchObject({
      same: 'yes',
      checks: { words: true, pixels: true, value: true },
    })
    const without = await openCitation(text, { file: scan })
    expect(without).toMatchObject({ same: 'unclear', checks: { file: true, pixels: true } })
    expect(without.reason).toContain('came from "reader 1.0"')
    const other = readerOf(typed, (word) => ({ ...word, text: word.text.replace('23.4', '28.4') }))
    expect((await openCitation(text, { file: scan, words: other })).same).toBe('no')
  })

  it('compares two versions, and marks what the reader is not sure about', async () => {
    const small = (value: string) => sheet([[value, 8, 20]], '', '', '200 40')
    const words = readerOf(small('28.4'), (word) => ({ ...word, confidence: 0.6 }))
    // The old file has stored words, so only the new one is read. Both pages are pictures too.
    const file = await scanOf(small('28.4'))
    const report = await findChanges(small('23.4'), file, { words })
    if (report.kind !== 'documents') throw new Error('Expected documents')
    expect(report.words).toMatchObject([
      { kind: 'value', old: { text: '23.4' }, new: { text: '28.4', unsure: true } },
    ])
    expect(report.words[0]?.old?.unsure).toBeUndefined()
    // Apart from the words, which the list above tells, the pages look the same.
    expect(report.figures).toMatchObject([{ name: 'page 1', verdict: 'same' }])
    // Nobody compared the words without the reader.
    const alone = await findChanges(small('23.4'), file)
    if (alone.kind !== 'documents') throw new Error('Expected documents')
    expect([alone.words, alone.figures]).toMatchObject([[], [{ verdict: 'unclear' }]])
    expect(report.notes[0]).toContain('reader 1.0 read the words of page 1 of the new file')
    // White words on the same picture. There, another number is a mistake of the reader.
    const old = await scanOf(small('23.4'), '0 Tr 1 g /F 8 Tf 1 0 0 1 90 20 Tm (23.4) Tj')
    const equal = await findChanges(old, await scanOf(small('23.4')), { words })
    if (equal.kind !== 'documents') throw new Error('Expected documents')
    expect([equal.words, equal.figures.map(({ verdict }) => verdict)]).toEqual([[], ['same']])
    await expect(
      findChanges(old, file, { words: () => Promise.reject(new Error('no program')) }),
    ).rejects.toMatchObject({ code: 'WORDS_FAILED' })
  })

  it('works in a shell with a function that its owner gives', async () => {
    const files = {
      stat: async (path: string) =>
        path === 'a.pdf' ? { bytes: scan.length, folder: false } : undefined,
      read: async () => scan,
      list: async () => [],
      write: async () => {},
    }
    const run = (args: string[], words?: ReadWords) =>
      runCommand(args, files, words ? { words } : {})
    expect((await run(['text', 'a.pdf'], reader)).stdout).toBe(
      '=== a.pdf p. 1\nFan Power\nLow 17.9\nHigh 23.4\n',
    )
    expect(await run(['cite', 'a.pdf', '--find', '23.4'], reader)).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining('"yes"'),
    })
    expect((await run(['text', 'a.pdf'])).stderr).toContain('no program that reads scans')
    const refused = await run(['text', 'a.pdf', '--words', 'tesseract'])
    expect(refused).toMatchObject({ exitCode: 1 })
    expect(refused.stderr).toContain('There is no --words here.')
  })
})

describe('what the function gives', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const word = { text: '23.4', x: 510, y: 270, width: 60, height: 30 }
  const one = (change: object) => () => ({ by: 'reader', words: [{ ...word, ...change }] })
  const failed = async (words: unknown) => {
    // The function is not checked by its types here, as in an application in JavaScript.
    const options = { words: words as ReadWords }
    const error: unknown = await textOf(scan, options.words).catch((reason: unknown) => reason)
    if (!(error instanceof ImageError)) throw new Error('Expected an ImageError')
    expect(error.code).toBe(typeof words === 'function' ? 'WORDS_FAILED' : 'INVALID_INPUT')
    return error.message
  }

  it.each([
    ['no function', 'tesseract', 'Pass a function in "words"'],
    ['nothing', () => undefined, 'returned undefined for page 1. Return { by'],
    ['a list', () => [], 'did not say who read page 1'],
    ['a name with a line break', () => ({ by: 'a\nb', words: [] }), 'did not say who'],
    ['no list', () => ({ by: 'reader', words: 'a b' }), 'returned string in "words"'],
    ['too many words', () => ({ by: 'reader', words: { length: 1e9 } }), 'returned object'],
    ['a long list', () => ({ by: 'r', words: Array(100_001) }), 'Return at most 100000.'],
    ['a list with holes', () => ({ by: 'r', words: Array(3) }), 'a wrong word 1 for page 1'],
    ['a number as text', one({ text: 23.4 }), '"text" is number. Give a text.'],
    ['a place as text', one({ x: '510' }), 'has x string, y 270'],
    ['no number', one({ y: Number.NaN }), 'y NaN'],
    ['an empty box', one({ width: 0 }), 'with a width and a height above 0'],
    ['a box outside', one({ x: 5000 }), 'is outside of the picture, which has 833 x 542 pixels'],
    ['places from 0 to 1', one({ x: 0.6, y: 0.5, width: 0.1, height: 0.1 }), 'from 0 to 1'],
    ['percent', one({ confidence: 95 }), 'has the confidence 95. Give a number from 0 to 1'],
    ['a long word', one({ text: 'x'.repeat(1001) }), 'is longer than 1000 letters'],
    [
      'the whole page as every box',
      () => ({ by: 'r', words: Array(9).fill({ ...word, x: 0, y: 0, width: 833, height: 542 }) }),
      'cover the picture more than 4 times',
    ],
    [
      'words where nothing stands',
      () => ({ by: 'r', words: Array.from({ length: 9 }, (_, i) => ({ ...word, x: i, y: 9 })) }),
      'at places where the picture is empty',
    ],
  ])('is refused: %s', async (_, words, message) => {
    expect(await failed(words)).toContain(message)
  })

  it('can be an error, an object that throws, or nothing within ten minutes', async () => {
    expect(await failed(() => Promise.reject(new Error('no program')))).toBe(
      'The function in "words" failed for page 1: no program',
    )
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error('trap')
        },
        getPrototypeOf() {
          throw new Error('trap')
        },
      },
    )
    expect(await failed(() => trap)).toContain('trap')
    expect(
      await failed(() => {
        throw trap
      }),
    ).toContain('it gave no message')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let stopped: AbortSignal | undefined
    const late = failed(({ signal }: PageToRead) => {
      stopped = signal
      queueMicrotask(() => vi.advanceTimersByTime(600_000))
      return new Promise(() => {})
    })
    expect(await late).toContain('gave no answer for page 1 within 600 seconds')
    expect(stopped?.aborted).toBe(true)
  })

  it('is asked for again after a mistake, and a cancelled call stops it', async () => {
    let calls = 0
    const paper = await openPdfPages(scan, {
      words: (page) => (calls++ ? reader(page) : Promise.reject(new Error('busy'))),
    })
    await expect(paper.text(1)).rejects.toThrow('busy')
    expect((await paper.text(1)).lines).toHaveLength(3)
    paper.close()
    const stop = new AbortController()
    const words: ReadWords = () => {
      stop.abort(new Error('enough'))
      return new Promise(() => {})
    }
    await expect(cite(scan, { find: 'a', words, signal: stop.signal })).rejects.toThrow('enough')
  })

  it('never breaks a page, whatever it is', async () => {
    let state = 7
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 2 ** 32
    }
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
    const odd = [undefined, null, Number.NaN, -1, 1e308, '5', '', [], {}, 5n, Symbol('s')]
    const texts = ['23.4', 'a b', '\0', '\ud800', 'ﷺ', 'שלום', '\u202e12', '.', 'e\u0301', '-7']
    let read = 0
    for (let turn = 0; turn < 15; turn++) {
      const mistakes = turn % 3 === 0
      const words = Array.from({ length: Math.ceil(random() * 30) }, () => ({
        text: mistakes && random() < 0.1 ? pick(odd) : pick(texts),
        x: mistakes && random() < 0.1 ? pick(odd) : 40 + random() * 600,
        y: 80 + random() * 200,
        width: 60 + random() * 100,
        height: 1 + random() * 100,
        confidence: pick([undefined, 0, 0.5, 1]),
      }))
      try {
        const page = await textOf(scan, (() => ({ by: 'r', words })) as unknown as ReadWords)
        read++
        for (const [text, x, y, width, height] of page.lines.flat()) {
          expect(text.trim()).not.toBe('')
          expect(Math.min(x, y, width - 1, height - 1)).toBeGreaterThanOrEqual(0)
          expect(x + width).toBeLessThanOrEqual(page.width)
          expect(y + height).toBeLessThanOrEqual(page.height)
        }
      } catch (error) {
        expect(error).toMatchObject({ code: 'WORDS_FAILED' })
      }
    }
    expect(read).toBeGreaterThan(2)
  })
})
