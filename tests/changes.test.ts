import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp, { type Sharp } from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareCommand } from '../src/blocks/compare/cli.ts'
import { answerOf } from '../src/changes/answer.ts'
import { findChanges as browserChanges } from '../src/changes/index.ts'
import { findChanges } from '../src/changes/node.ts'
import type { ChangeReport, FolderChanges, PictureChange } from '../src/changes/types.ts'
import { paper, scene, signed } from './helpers/changes.ts'

const { signal } = new AbortController()
const jpeg = { quality: 85 }
let folder = ''
let report: FolderChanges
const [old, next] = [() => join(folder, 'old'), () => join(folder, 'new')]
const byName = (name: string): PictureChange | undefined =>
  report.pictures.find((picture) => (picture.new ?? picture.old) === name)

function pictures(changes: ChangeReport): FolderChanges {
  if (changes.kind !== 'pictures') throw new Error('Expected pictures')
  return changes
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'changes-'))
  for (const path of [old(), next()]) await mkdir(path)
  const save = async (name: string, before: Sharp | Buffer, after: Sharp | Buffer) => {
    const bytes = (picture: Sharp | Buffer) =>
      Buffer.isBuffer(picture) ? picture : picture.jpeg(jpeg).toBuffer()
    await writeFile(join(old(), name), await bytes(before))
    await writeFile(join(next(), name), await bytes(after))
  }
  const twice = await scene(1).jpeg(jpeg).toBuffer()
  await save('bytes.jpg', twice, twice)
  await save('again.jpg', scene(2), sharp(await scene(2).jpeg(jpeg).toBuffer()))
  await save('smaller.jpg', scene(3), scene(3).resize(192))
  await save('light.jpg', scene(4), scene(4).linear(1.08, 4))
  await save('edge.jpg', scene(5), scene(5).extract({ left: 0, top: 10, width: 278, height: 206 }))
  await save('sign.jpg', await signed(6, '358'), await signed(6, '368'))
  await save('one.jpg', scene(7), scene(8))
  await save('two.jpg', scene(8), scene(7))
  await save('stranger.jpg', scene(9), scene(10))
  await save('mirror.jpg', scene(11), scene(11).flop())
  await save('turn.jpg', scene(12), scene(12).rotate(90))
  await save('broken.jpg', scene(13), Buffer.from('no picture'))
  await writeFile(join(old(), 'format.png'), await scene(14).png().toBuffer())
  await writeFile(join(next(), 'format.webp'), await scene(14).webp({ quality: 85 }).toBuffer())
  await writeFile(join(old(), 'IMG_1.jpg'), await scene(15).jpeg(jpeg).toBuffer())
  await writeFile(join(next(), 'harbor.jpg'), await scene(15).jpeg({ quality: 70 }).toBuffer())
  // A chart of thin pale lines on paper. In a tiny view it is almost even.
  const chart = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><path fill="#fbf7ec" d="M0 0h640v400H0"/><path fill="none" stroke="#c9b9a9" d="M20 90L180 210 340 120 620 180M20 330L260 250 480 350 620 300"/></svg>',
    ),
  )
    .png()
    .toBuffer()
  await writeFile(join(old(), 'Chart 1.png'), chart)
  await writeFile(join(next(), 'costs.jpg'), await sharp(chart).resize(290).jpeg(jpeg).toBuffer())
  await writeFile(join(old(), 'gone.jpg'), await scene(16).jpeg(jpeg).toBuffer())
  await writeFile(join(next(), 'new.jpg'), await scene(17).jpeg(jpeg).toBuffer())
  report = pictures(await findChanges(old(), next(), { pictures: true, sheet: true }))
}, 60_000)
afterAll(() => rm(folder, { recursive: true }))

describe('two folders of pictures', () => {
  it('says how the same picture was saved', () => {
    expect(byName('bytes.jpg')).toMatchObject({ verdict: 'same', identical: true })
    expect(byName('again.jpg')).toEqual({ verdict: 'same', old: 'again.jpg', new: 'again.jpg' })
    expect(byName('smaller.jpg')).toMatchObject({ verdict: 'same', scale: 0.667 })
    expect(byName('light.jpg')).toMatchObject({ verdict: 'same', brighter: expect.any(Number) })
    expect(byName('edge.jpg')).toMatchObject({ verdict: 'same', cut: 0.92 })
    expect(byName('format.webp')).toMatchObject({
      verdict: 'same',
      old: 'format.png',
      formats: ['PNG', 'WebP'],
    })
  })

  it('gives the place of an edit in both pictures', () => {
    const { verdict, changes = [] } = byName('sign.jpg') ?? {}
    expect([verdict, changes.length]).toEqual(['edited', 1])
    // The middle digit of a sign at 200, 90.
    for (const [x, y, w, h] of [changes[0]?.old, changes[0]?.new].map((box) => box ?? [])) {
      expect(x).toBeGreaterThanOrEqual(208)
      expect((x ?? 0) + (w ?? 0)).toBeLessThanOrEqual(236)
      expect(y).toBeGreaterThanOrEqual(90)
      expect((y ?? 0) + (h ?? 0)).toBeLessThanOrEqual(122)
    }
  })

  it('tells another picture from a picture with another name or place', () => {
    expect(byName('one.jpg')).toMatchObject({ verdict: 'other', was: 'two.jpg' })
    expect(byName('two.jpg')).toMatchObject({ verdict: 'other', was: 'one.jpg' })
    expect(byName('stranger.jpg')).toMatchObject({ verdict: 'other' })
    expect(byName('stranger.jpg')).not.toHaveProperty('was')
    expect(byName('harbor.jpg')).toMatchObject({ verdict: 'moved', old: 'IMG_1.jpg' })
    expect(byName('costs.jpg')).toMatchObject({ verdict: 'moved', old: 'Chart 1.png' })
    expect(byName('gone.jpg')).toEqual({ verdict: 'gone', old: 'gone.jpg' })
    expect(byName('new.jpg')).toEqual({ verdict: 'new', new: 'new.jpg' })
    expect(byName('mirror.jpg')).toMatchObject({ verdict: 'mirrored' })
    expect(byName('turn.jpg')).toMatchObject({ verdict: 'turned', turned: 90 })
  })

  it('counts all of them and names each file that it cannot read', () => {
    expect(report.summary).toBe(
      '17 pictures: 6 same, 1 edited, 3 other, 2 moved, 1 mirrored, 1 turned, 1 new, 1 gone, 1 not read',
    )
    expect(report.failed.map(({ file }) => file)).toEqual(['new/broken.jpg'])
  })

  it('draws the pairs and the changed parts', async () => {
    const names = report.parts?.map(({ name }) => name)
    expect(names).toContain('sign.jpg-old.png')
    expect(names).toContain('sign.jpg-new.png')
    expect(names).not.toContain('again.jpg-new.png')
    const part = report.parts?.find(({ name }) => name === 'sign.jpg-new.png')
    const { width, height } = await sharp(part?.bytes).metadata()
    expect([width, height]).toEqual([part?.width, part?.height])
    const drawn = await sharp(report.sheet?.bytes).metadata()
    expect([drawn.width, drawn.height]).toEqual([report.sheet?.width, report.sheet?.height])
  })

  it('takes files in a browser and gives the same answer', async () => {
    const files = async (path: string) => [
      new File([await readFile(join(path, 'sign.jpg'))], 'sign.jpg'),
    ]
    const changes = pictures(await browserChanges(await files(old()), await files(next())))
    expect(changes.summary).toBe('1 picture: 1 edited')
    expect(changes.pictures).toEqual([byName('sign.jpg')])
  })

  it('says in both directions that a file has another number of frames', async () => {
    const still = await scene(18).gif().toBuffer()
    const moving = await sharp([still, await scene(19).gif().toBuffer()], {
      join: { animated: true },
    })
      .gif()
      .toBuffer()
    const file = (bytes: Buffer) => [new File([new Uint8Array(bytes)], 'a.gif')]
    for (const [before, after, counts] of [
      [moving, still, '2 before, 1 now'],
      [still, moving, '1 before, 2 now'],
    ] as const)
      expect((await browserChanges(file(before), file(after))).notes).toEqual([
        '1 file has several pictures or frames. Only the first of each was compared.',
        `The number of pictures or frames changed in a.gif (${counts}).`,
      ])
  })

  it('stops, and refuses what it cannot compare', async () => {
    const stopped = AbortSignal.abort(new Error('enough'))
    await expect(findChanges(old(), next(), { signal: stopped })).rejects.toThrow('enough')
    await expect(findChanges(old(), join(next(), 'new.jpg'))).rejects.toThrow('two folders')
    await expect(findChanges([], [])).rejects.toThrow('no files')
  })
})

describe('evidence that is not enough', () => {
  const saved = (picture: Sharp) => picture.png().toBuffer()
  const verdict = async (before: Buffer, after: Buffer) =>
    pictures(await findChanges(before, after)).pictures[0]

  it('draws both edits from the same pixels as a comparison of two lists', async () => {
    const before = await saved(scene(22))
    const after = await saved(
      sharp(before).composite(
        [25, 218].map((left) => ({
          input: { create: { width: 14, height: 14, channels: 3 as const, background: 'black' } },
          top: 96,
          left,
        })),
      ),
    )
    const options = { sheet: true, pictures: true }
    const pair = pictures(await findChanges(before, after, options))
    expect(pair.parts).toHaveLength(4)
    expect(pair.sheet?.bytes.length).toBeGreaterThan(0)
    expect(pair).toEqual(await findChanges([before], [after], options))
  })

  it('sees a small edit in a reduced copy of a JPEG with strong colors', async () => {
    const [width, height] = [384, 256]
    const boxes = Uint8Array.from(
      { length: width * height * 3 },
      (_, i) => ((Math.floor(i / 39) + Math.floor(i / (width * 57)) + (i % 3)) % 2) * 255,
    )
    const large = await sharp(boxes, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 96, chromaSubsampling: '4:2:0' })
      .toBuffer()
    // Decode the whole photo first. Sharp would otherwise use reduced JPEG samples.
    const copy = await sharp(await sharp(large).raw().toBuffer(), {
      raw: { width, height, channels: 3 },
    })
      .resize(96, 64, { kernel: 'mitchell' })
      .raw()
      .toBuffer()
    const png = (data: Uint8Array) =>
      saved(sharp(data, { raw: { width: 96, height: 64, channels: 3 } }))
    const edited = Uint8Array.from(copy)
    for (let y = 22; y < 30; y++)
      for (let i = 3 * (96 * y + 36); i < 3 * (96 * y + 44); i++) {
        const level = copy[i] ?? 0
        edited[i] = level < 128 ? level + 100 : level - 100
      }
    expect((await verdict(large, await png(copy)))?.verdict).toBe('same')
    expect((await verdict(large, await png(edited)))?.verdict).toBe('edited')
  })

  it('calls a faint mark between equal pixels unclear, and one visible pixel an edit', async () => {
    const plain = await saved(scene(20))
    const marked = (levels: number, size: number) =>
      saved(
        sharp(plain).composite([
          {
            input: {
              create: {
                width: size,
                height: size,
                channels: 4,
                background: { r: 0, g: 0, b: 0, alpha: levels / 100 },
              },
            },
            left: 121,
            top: 80,
          },
        ]),
      )
    expect(await verdict(plain, await marked(10, 8))).toMatchObject({
      verdict: 'unclear',
      reason: expect.stringContaining('faint'),
      changes: [{ old: [120, 80, 16, 8] }],
    })
    expect(await verdict(plain, await marked(60, 1))).toMatchObject({ verdict: 'edited' })
    // Under another name it is not new, and the old one is not gone.
    const renamed = await findChanges(
      [new File([plain], 'IMG_1.png')],
      [new File([await marked(10, 8)], 'harbor.png')],
    )
    expect(pictures(renamed).pictures).toMatchObject([
      { verdict: 'unclear', old: 'IMG_1.png', new: 'harbor.png' },
    ])
  })

  it('does not take a darker copy of a photo with lost light for an edit', async () => {
    const bright = await scene(21).linear(1.25, 0).jpeg({ quality: 90 }).toBuffer()
    const plain = await scene(21).jpeg({ quality: 90 }).toBuffer()
    expect((await verdict(bright, plain))?.verdict).not.toBe('edited')
  })
})

describe('two PDF files', () => {
  let files: [Buffer, Buffer]
  beforeAll(async () => {
    const shown = async (seed: number) => scene(seed).jpeg(jpeg).toBuffer()
    const row = (y: number, ...cells: string[]) =>
      cells.map((cell, i) => [72 + 130 * i, y, cell] as const)
    const table = (power: string) => [
      ...row(80, 'Model', 'Power (W)', 'Noise (dB)'),
      ...row(100, 'M-07', '340', '49.2'),
      ...row(120, 'M-12', power, '51.0'),
      ...row(140, 'M-15', '610', '55.4'),
    ]
    const text = (y: number, ...lines: string[]) =>
      lines.map((line, i) => [72, y + 16 * i, line] as const)
    const moved = [
      'The pump runs without oil and needs no belt.',
      'Its housing is made of one piece of cast iron.',
    ]
    const page = (number: number, day: string) =>
      [72, 760, `Printed on ${day}, page ${number}`] as const
    files = [
      paper([
        {
          lines: [...table('499'), ...text(180, ...moved), page(1, '4 May')],
          pictures: [
            [72, 400, await shown(30)],
            [320, 400, await shown(31)],
          ],
        },
        { lines: [...text(80, 'Ask the workshop before you open the valve.'), page(2, '4 May')] },
      ]),
      paper([
        {
          lines: [...table('745'), page(1, '9 June')],
          pictures: [
            [72, 400, await shown(30)],
            [320, 400, await shown(32)],
          ],
        },
        {
          lines: [
            ...text(80, 'Ask the workshop before you open the valve.', ...moved),
            ...text(160, 'A new filter is part of each delivery since March.'),
            page(2, '9 June'),
          ],
        },
      ]),
    ]
  })

  it('names each changed value with its row and heading, and counts moved text', async () => {
    const changes = await findChanges(...files)
    if (changes.kind !== 'documents') throw new Error('Expected documents')
    expect(changes.pages).toEqual({ old: 2, new: 2 })
    const [running, value, added, ...more] = changes.words
    expect(more).toEqual([])
    expect(running).toMatchObject({ kind: 'running', times: 2 })
    expect(value).toMatchObject({
      kind: 'value',
      old: { page: 1, text: '499' },
      new: { page: 1, text: '745' },
      near: 'M-12, Power (W)',
    })
    expect(added).toMatchObject({
      kind: 'new',
      new: { page: 2, text: 'A new filter is part of each delivery since March.' },
    })
    expect(changes.moved).toBe(1)
    expect(changes.figures.map(({ verdict }) => verdict).sort()).toEqual(['other', 'same'])
  })

  it('keeps a moved, a lost and a new row apart when rows share their first words', async () => {
    const row = (name: string, made: string, number: number) => [
      `${name}`,
      `Made for the ${made}, order number ${number}, ${number / 4} EUR`,
    ]
    const [fan, valve, belt] = [
      row('Quiet fan', 'second floor', 85_941),
      row('Small valve', 'small tank', 55_110),
      row('Blue belt', 'cold chamber', 21_673),
    ]
    const pump = row('Green pump', 'main line', 83_065)
    const added = 'The roof was painted again in June, so the ladder stands outside.'
    const list = (...rows: string[][]) =>
      paper([{ lines: rows.flat().map((text, i) => [72, 40 + 30 * i, text] as const) }], 400)
    const changes = await findChanges(
      list(fan, valve, belt, pump),
      list(['Quiet fan'], valve, fan.slice(1), [added], ['Blue belt'], pump),
    )
    if (changes.kind !== 'documents') throw new Error('Expected documents')
    expect(changes.moved).toBeGreaterThan(0)
    expect(changes.words.map(({ kind, old, new: next }) => [kind, (old ?? next)?.text])).toEqual([
      ['new', added],
      ['gone', belt[1]],
    ])
    // A name that moved below a new note is not gone.
    const noted = await findChanges(
      list(valve, belt, ['P-518 Colony']),
      list(['Photo to follow', 'P-518 Colony'], valve, belt),
    )
    expect(noted).toMatchObject({
      words: [{ kind: 'new', new: { text: 'Photo to follow' } }],
    })
  })

  it('finds no change between a file and itself', async () => {
    const changes = await findChanges(files[0], files[0])
    expect(changes).toMatchObject({
      words: [],
      moved: 0,
      summary: expect.stringContaining('no change'),
    })
  })

  /** Sixteen times the same words. The first ones can stand a little to the right. */
  const lines = (by = 0) =>
    Array.from({ length: 16 }, (_, i) => {
      const [x, y] = [72 + 120 * (i % 4), 30 + 20 * Math.floor(i / 4)]
      return [i ? x : x + by, y, 'Open the valve'] as const
    })

  it('does not take a letter that a program moved by a hair for an edit', async () => {
    const paths = [join(folder, 'one.pdf'), join(folder, 'two.pdf')]
    for (const [i, path] of paths.entries())
      await writeFile(path, paper([{ lines: lines(0.15 * i) }], 120))
    const answer = await compareCommand([...paths, '--page', '1'], signal)
    expect(answer).toMatchObject({ verdict: 'same' })
  })

  it('says when a line, or the background of the same words, looks different', async () => {
    const rule = '72 20 200 2 re f'
    const plain = paper([{ lines: lines(), shapes: rule }], 120)
    const look = async (shapes: string) => {
      const changes = await findChanges(plain, paper([{ lines: lines(), shapes }], 120))
      return changes.kind === 'documents' && [changes.figures[0], changes.failed.length]
    }
    expect(await look(`${rule} 400 12 40 6 re f`)).toMatchObject([
      { verdict: 'edited', name: 'drawing on page 1' },
      0,
    ])
    expect(await look(`${rule} 0.7 g 70 66 90 16 re f 0 g`)).toMatchObject([
      { verdict: 'unclear', reason: expect.stringContaining('words are the same') },
      0,
    ])
    expect(await look(`${rule} 200 10 350 100 re f`)).toMatchObject([
      { verdict: 'unclear', reason: expect.stringContaining('their background') },
      0,
    ])
    // A command that makes no sense changes nothing on the page.
    expect(await look(`Q ${rule}`)).toEqual([undefined, 0])
  })

  it('wants two PDF files', async () => {
    const picture = await scene(1).png().toBuffer()
    await expect(findChanges(files[0], picture)).rejects.toThrow('another PDF file')
  })

  it('answers in the shell with one line for each change', async () => {
    const paths = [join(folder, 'old.pdf'), join(folder, 'new.pdf')]
    for (const [i, path] of paths.entries()) await writeFile(path, files[i] ?? '')
    const answer = String(await compareCommand(paths, signal))
    expect(JSON.parse(answer)).toMatchObject({
      summary: '2 figures: 1 same, 1 other. Words: 1 value, 1 new part, 1 running line, 1 moved',
      changed: [{ verdict: 'other' }],
    })
    expect(answer.split('\n').filter((line) => line.startsWith('{"kind":"value"'))).toHaveLength(1)
    await expect(compareCommand([...paths, '--output', 'a.png'], signal)).rejects.toThrow(
      '--output',
    )
  })
})

describe('the command', () => {
  it('writes the sheet and the changed parts', async () => {
    const [sheet, parts] = [join(folder, 'sheet.png'), join(folder, 'parts')]
    const files = [join(folder, 'a'), join(folder, 'b')]
    for (const [i, path] of files.entries()) {
      await mkdir(path)
      for (const name of ['sign.jpg', 'bytes.jpg'])
        await writeFile(join(path, name), await readFile(join(i ? next() : old(), name)))
    }
    const answer = await compareCommand([...files, '--sheet', sheet, '--pictures', parts], signal)
    expect(JSON.parse(String(answer))).toMatchObject({
      summary: '2 pictures: 1 same, 1 edited',
      same: '1 with the same bytes (bytes.jpg)',
      changed: [{ verdict: 'edited', name: 'sign.jpg' }],
      sheet,
      pictures: parts,
    })
    expect((await readdir(parts)).sort()).toEqual(['sign.jpg-new.png', 'sign.jpg-old.png'])
    expect((await sharp(sheet).metadata()).format).toBe('png')
    await expect(compareCommand([...files, '--pictures', parts], signal)).rejects.toThrow('empty')
    await expect(compareCommand([old(), sheet], signal)).rejects.toThrow('two folders')
  })

  it('puts the verdict in front for two pictures', async () => {
    const pair = (name: string) => [join(old(), name), join(next(), name)]
    const smaller = await compareCommand(pair('smaller.jpg'), signal)
    expect(Object.entries(smaller).slice(1, 3)).toEqual([
      ['verdict', 'same'],
      ['about', 'smaller, 0.667 times the width'],
    ])
    expect(smaller).toMatchObject({ similarity: expect.any(Number), report: expect.any(String) })
    const sign = await compareCommand(pair('sign.jpg'), signal)
    expect(sign).toMatchObject({ verdict: 'edited', changed: [{}], changes: [{}] })
    await expect(compareCommand([...pair('sign.jpg'), '--all'], signal)).rejects.toThrow('--all')
  })

  it('stays short for 200 pictures, and lists all of them on request', () => {
    const many: FolderChanges = {
      kind: 'pictures',
      summary: '200 pictures: 80 same, 120 edited',
      counts: { same: 80, edited: 120 },
      pictures: Array.from({ length: 200 }, (_, i) => ({
        verdict: i % 5 < 2 ? 'same' : 'edited',
        old: `IMG_${i}.jpg`,
        new: `IMG_${i}.jpg`,
        ...(i % 5 < 2
          ? { scale: 0.5 }
          : {
              changes: Array.from({ length: 8 }, () => ({
                old: [120, 230, 40, 50] as const,
                new: [60, 115, 20, 25] as const,
                kind: 'detail' as const,
                strength: 9,
              })),
            }),
      })),
      failed: [],
      notes: [],
    }
    const short = answerOf(many)
    expect(short.length).toBeLessThan(4100)
    const { changed, notes, same } = JSON.parse(short)
    expect(same).toBe('80 smaller')
    expect(notes).toEqual([
      `${120 - changed.length} more changed pictures did not fit here. Use --all to list everything.`,
    ])
    expect(JSON.parse(answerOf(many, { all: true })).changed).toHaveLength(120)
  })
})
