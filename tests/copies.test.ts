import { utimesSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { findCopies as browserCopies } from '../src/browser.ts'
import { findChanges } from '../src/changes/index.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { encodeTiffDocument } from '../src/codecs/tiff.ts'
import { copiesCommand } from '../src/copies/cli.ts'
import { groups } from '../src/copies/search.ts'
import type { CopyLink } from '../src/copies/types.ts'
import { createImageLibrary, findCopies, openView } from '../src/index.ts'
import { openInspection } from '../src/inspect/index.ts'
import { extract, inspect, preview, scan } from '../src/inspect/node.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { figureCrop } from './helpers/copy-figure.ts'
import { facade, window } from './helpers/facade.ts'
import { bits } from './helpers/jbig2.ts'
import { editedPair } from './helpers/locate.ts'
import { npyFile } from './helpers/engine-job.ts'
import { gray, objects, parts, pdf, streamObject } from './helpers/pdf.ts'
import { maskedScan } from './helpers/pdf-ink.ts'
import { smallTiff } from './helpers/small-tiff.ts'
import { movingCells, stackTiff } from './helpers/stack-tiff.ts'
import { makeDng } from './support/dng.ts'
import { makePsd } from './support/make-psd.ts'

const library = createImageLibrary([pngCodec, jpegCodec])
const named = (name: string, input: Uint8Array) => ({ name, input })

function texture(seed: number, width = 144, height = 128) {
  return Uint8Array.from({ length: width * height }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
}
function photo(data: Uint8Array, width = 144, height = 128) {
  return library.fromRaw(data, { width, height, format: 'gray8' })
}
it('groups original samples across TIFF and NPY and separates byte matches', async () => {
  const tiff = smallTiff({ width: 17, height: 12, bytesPerSample: 2 })
  const { npy } = await extract(tiff)
  const different = npy.slice()
  different[different.length - 1] = 8
  const files = [
    named('b.tif', tiff),
    named('a.npy', npy),
    named('c.tif', tiff),
    named('d.npy', different),
  ]
  const report = await findCopies(files)
  expect(report.failed).toEqual([])
  expect(report.groups).toMatchObject([
    {
      name: 'a.npy',
      names: ['a.npy', 'b.tif', 'c.tif'],
      links: [
        { foundBy: 'pixels', same: 1 },
        { foundBy: 'bytes', same: 1 },
      ],
    },
  ])
  expect((await findCopies(files.reverse())).groups).toEqual(report.groups)
})
it('checks a hash with pixels and reports JPEG quality', async () => {
  const image = photo(texture(42))
  const report = await findCopies([
    named('a.png', await image.png().toBuffer({})),
    named('b.jpg', await image.jpeg({ quality: 87 }).toBuffer({})),
  ])
  expect(report.files[1]).toMatchObject({
    format: 'jpeg',
    jpegQuality: 87,
    width: 144,
    height: 128,
  })
  expect(report.links).toMatchObject([{ foundBy: 'hash', scale: 1, mirrored: false }])
})
it('says when one of several equal places is named', async () => {
  const change = '<path d="M66 118 v-22 l5 -9 l6 7 h6 l6 -7 l5 9 v22z" fill="#111"/>'
  const files = [named('equal.jpg', await facade()), named('cat.jpg', await facade(change))]
  const cut = (whole: Uint8Array) => sharp(whole).extract(window).jpeg().toBuffer()
  const [equal, cat] = files
  if (!equal || !cat) return
  const { places } = await findCopies([equal], { of: await cut(equal.input) })
  expect(places).toMatchObject([
    { kind: 'inside', mirrored: false, reason: expect.stringMatching(/^Several places/) },
  ])
  const [found] = (await findCopies([cat], { of: await cut(cat.input) })).places
  expect(found).toMatchObject({ kind: 'inside', mirrored: false })
  expect(found?.reason ?? '').not.toContain('Several')
  expect(Math.abs(Number(found?.box.x) - window.left)).toBeLessThan(3)
  expect(Math.abs(Number(found?.box.y) - window.top)).toBeLessThan(3)
})
it('keeps a crop with its copies when a sheet shows it several times', async () => {
  const report = await findCopies(
    fileURLToPath(new URL('../docs-astro/public/demo-data/app/copies', import.meta.url)),
  )
  expect(report.groups.map((g) => g.names)).toEqual([
    ['crop.jpg', 'paper.pdf#dataset=0', 'small.jpg', 'turned.jpg'],
  ])
  expect(report.links.find((l) => l.from === 'crop.jpg' && l.to === 'sheet.webp')).toMatchObject({
    kind: 'inside',
    reason: expect.stringMatching(/^Several places/),
  })
})
it('finds a mirrored cutout in original coordinates', async () => {
  const a = texture(3)
  const b = Uint8Array.from({ length: 98 * 90 }, (_, i) =>
    Number(a[(Math.floor(i / 98) + 10) * 144 + 116 - (i % 98)]),
  )
  const report = await findCopies([
    named('a.png', await photo(a).png().toBuffer({})),
    named('b.png', await photo(b, 98, 90).png().toBuffer({})),
  ])
  expect(report.links).toMatchObject([
    { from: 'b.png', foundBy: 'locate', kind: 'mirrored', mirrored: true },
  ])
  expect(report.links[0]?.corners[0]?.x).toBeCloseTo(117, 0)
})
it('leaves variants and a common part out of groups', async () => {
  const { part, whole } = editedPair(160, 30)
  const report = await findCopies([named('p.gsf', part), named('w.gsf', whole)])
  expect(report.links).toMatchObject([{ kind: 'variant' }])
  expect(report.groups).toEqual([])
  const a = texture(6, 160, 144),
    b = texture(8, 160, 144)
  for (let y = 20; y < 110; y++) b.set(a.subarray(y * 160 + 12, y * 160 + 92), y * 160 + 39)
  const shared = await findCopies([
    named('a.png', await photo(a, 160, 144).png().toBuffer({})),
    named('b.png', await photo(b, 160, 144).png().toBuffer({})),
  ])
  expect(shared.links).toMatchObject([{ kind: 'shared' }])
  expect(shared.groups).toEqual([])
})
it('updates a folder index, reports failures and makes a sheet', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  const path = (name: string) => join(folder, name)
  try {
    const a = await photo(texture(8)).png().toBuffer({})
    await writeFile(path('a.png'), a)
    await writeFile(path('b.png'), a)
    await writeFile(path('bad.jpg'), Uint8Array.of(255, 216, 255, 224, 0, 16))
    const index = path('copies.index')
    await expect(findCopies(folder, { index: path('a.png') })).rejects.toThrow('picture')
    expect(await readFile(path('a.png'))).toEqual(a)
    const first = await findCopies(folder, { index })
    expect(first.failed).toMatchObject([{ file: 'bad.jpg' }])
    const second = await findCopies(folder, { index })
    expect(second.groups).toEqual(first.groups)
    expect(second.reused).toBe(3)
    await rename(path('b.png'), path('c.png'))
    const next = await findCopies(folder, { index })
    expect(next.reused).toBe(2)
    expect(next.groups[0]?.names).toEqual(['a.png', 'c.png'])
    await writeFile(index, (await readFile(index)).subarray(0, 12))
    const report = await copiesCommand(
      [folder, '--index', index, '--sheet', path('out.png')],
      new AbortController().signal,
    )
    expect(report.notes[0]).toContain('Rebuilt')
    const ask = (...args: string[]) =>
      copiesCommand([folder, ...args], new AbortController().signal)
    const asked = await ask('--of', path('a.png'), '--index', index, '--max-checks', '5')
    expect(asked.places.map((p) => [p.picture, p.kind])).toEqual([
      [{ file: path('a.png') }, 'identical'],
      [{ file: path('c.png') }, 'identical'],
      // The sheet of this group shows the picture twice.
      [{ file: path('out.png') }, 'inside'],
    ])
    expect(asked.places[2]?.reason).toContain('Several places')
    const files = (...paths: string[]) => copiesCommand(paths, new AbortController().signal)
    expect((await files(path('a.png'), path('c.png'))).groups[0]?.names).toEqual([
      path('a.png'),
      path('c.png'),
    ])
    expect((await files(path('a.png'))).groups).toEqual([])
    await expect(files(folder, path('a.png'))).rejects.toThrow('Pass one folder, or only files')
    await expect(files(path('a.png'), path('gone.png'))).rejects.toThrow('is not a file')
    expect(asked.groups).toEqual([])
    expect(asked.notes.at(-1)).toContain('Use --sheet NEW.png to see each place')
    const seen = await ask('--of', path('a.png'), '--sheet', path('b.png'))
    expect(seen).toMatchObject({ sheet: path('b.png'), places: asked.places })
    expect(seen.notes.join()).not.toContain('--sheet')
    await library.open(await readFile(path('b.png')))
    await rm(path('b.png'))
    await expect(ask('--max-checks', '5')).rejects.toThrow('--of PICTURE')
    await expect(findCopies(path('a.png'))).rejects.toThrow('This path is a file')
    // Two pictures side by side, as large as a sheet shows them.
    const drawn = await (await library.open(await readFile(path('out.png')))).metadata()
    expect([drawn.width, drawn.height]).toEqual([434, 250])
    await writeFile(path('a.png'), await photo(texture(7)).png().toBuffer({}))
    await rm(path('out.png'))
    expect((await findCopies(folder, { index })).groups).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
it('draws the groups in color with the same call in Node and a browser', async () => {
  const made = async (seed: number, red: number) => {
    const data = new Uint8Array(144 * 128 * 3)
    for (const [i, value] of texture(seed).entries()) data.set([red, value, value], i * 3)
    return library.fromRaw(data, { width: 144, height: 128, format: 'rgb8' }).png().toBuffer({})
  }
  const [one, two] = [await made(8, 255), await made(9, 0)]
  const list = [
    named('folder/a.png', one),
    named('b.png', one),
    named('c.png', two),
    named('d.png', two),
    named('alone.png', await made(10, 90)),
  ]
  const report = await findCopies(list, { sheet: true })
  expect(report.groups.map((group) => group.names)).toEqual([
    ['b.png', 'folder/a.png'],
    ['c.png', 'd.png'],
  ])
  const { sheet } = report
  if (!sheet) throw Error('No sheet')
  const { data, width, height } = await (await library.open(sheet.bytes)).toRaw()
  expect([sheet.width, sheet.height]).toEqual([width, height])
  // The picture that has no copy is not on the sheet.
  // Each group has its own row. This is the red of one pixel in each picture.
  const cells = [0, 1, 2, 3].map((i) => {
    const [x, y] = [110 + (i % 2) * 214, 124 + Math.floor(i / 2) * 226]
    return data[(y * width + x) * 3]
  })
  expect(cells).toEqual([255, 255, 0, 0])
  const other = (await browserCopies(list, { sheet: true })).sheet
  if (!other) throw Error('No sheet')
  expect((await (await library.open(other.bytes)).toRaw()).data).toEqual(data)
  expect((await findCopies(list.slice(3), { sheet: true })).sheet).toBeUndefined()
})
it('writes a folder on the sheet when two files of a group have one name', async () => {
  const picture = await photo(texture(8)).png().toBuffer({})
  /** Whether each of the two labels goes on to the right of `1.1 scan.png`. */
  const longer = async (names: readonly string[]) => {
    const { sheet } = await findCopies(
      names.map((name) => named(name, picture)),
      { sheet: true },
    )
    if (!sheet) throw Error('No sheet')
    const { data, width } = await (await library.open(sheet.bytes)).toRaw()
    return [0, 1].map((i) => {
      const labels = new Set<number | undefined>()
      for (let y = 20; y < 26; y++)
        for (let x = 80; x < 200; x++) labels.add(data[(y * width + 6 + i * 214 + x) * 3])
      return labels.size > 1
    })
  }
  expect(await longer(['first/scan.png', 'second/scan.png'])).toEqual([true, true])
  expect(await longer(['first/scan.png', 'second/copy.png'])).toEqual([false, false])
})
it('says when a sheet has no room for all pictures', async () => {
  const picture = await photo(texture(8)).png().toBuffer({})
  const list = Array.from({ length: 200 }, (_, i) => named(`${i}.png`, picture))
  const { sheet, notes, groups } = await findCopies(list, { sheet: true })
  expect(groups[0]?.names).toHaveLength(200)
  expect(Math.max(sheet?.width ?? 0, sheet?.height ?? 0)).toBeLessThanOrEqual(1568)
  expect(notes.join()).toMatch(/The sheet shows the first \d+ of 200 pictures in groups\./u)
})
it('gives addresses that open from any directory, for every picture in a report', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  const directory = process.cwd()
  try {
    const folder = join(root, 'papers')
    const [other, decoy, wanted] = [3, 5, 9].map((seed) => photo(texture(seed)))
    // One name everywhere, and a wrong picture under that name in the working directory.
    for (const [path, picture] of [
      ['papers/a.png', other],
      ['papers/2019/new/a.png', wanted],
      ['papers/2020/a.png', wanted],
      ['a.png', decoy],
      ['2019/new/a.png', decoy],
    ] as const) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), (await picture?.png().toBuffer({})) ?? '')
    }
    const of = join(root, 'papers/2020/a.png')
    const expected = [join(folder, '2019/new/a.png'), of]
    process.chdir(root)
    const index = join(root, 'copies.index')
    for (const options of [{}, { index }, { index }])
      for (const input of ['papers', folder]) {
        const report = await findCopies(input, options)
        expect(report.groups[0]?.pictures.map((p) => p.file)).toEqual(expected)
        expect(report.files.map((f) => f.picture.file)).toEqual([
          ...expected,
          join(folder, 'a.png'),
        ])
        const asked = await findCopies(input, { of, ...options })
        expect(asked.places.map((p) => p.picture.file).sort()).toEqual(expected)
        expect(asked.files.every((f) => expected.includes(String(f.picture.file)))).toBe(true)
      }
    const saved = await findCopies(folder, { index })
    process.chdir(tmpdir())
    const views = await Promise.all(
      [saved.groups[0]?.pictures[0] ?? '', of].map((p) => openView(p)),
    )
    expect(views[0]?.overview.bytes).toEqual(views[1]?.overview.bytes)
    await Promise.all(views.map((view) => view.close()))
  } finally {
    process.chdir(directory)
    await rm(root, { recursive: true, force: true })
  }
})
it('says what to pass for a single file or a URL', async () => {
  const list = 'Pass a list of files',
    urls = 'findCopies does not take URLs'
  const url = 'https://example.com/a.png'
  const wrong: [string, unknown, object?][] = [
    [list, new File([], 'photo.jpg')],
    [list, undefined],
    [urls, new URL('file:///photos/')],
    [urls, url],
    [urls, [new URL(url)]],
    [urls, [{ file: url }]],
    [urls, [], { of: url }],
    ['Use maxChecks together with "of"', [], { maxChecks: 5 }],
  ]
  for (const [message, ...input] of wrong)
    for (const find of [findCopies, browserCopies])
      await expect(Reflect.apply(find, undefined, input)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringContaining(message),
      })
  await expect(findCopies([], { of: 'nothing.png' })).rejects.toThrow('There is no file at')
})

it('stops when the progress callback cancels the run', async () => {
  const controller = new AbortController()
  await expect(
    findCopies([named('a.png', await photo(texture(9)).png().toBuffer({}))], {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
})
it('rebuilds 500 damaged indexes without trusting the saved bounds', async () => {
  const files = [new File([smallTiff({ width: 4, height: 3, bytesPerSample: 1 }).slice()], 'a.tif')]
  const { index } = await browserCopies(files)
  let seed = 37
  for (let i = 0; i < 500; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const copy = index.slice(0, i % 2 ? index.length : 1 + (seed % (index.length - 1)))
    const j = seed % copy.length
    copy[j] = Number(copy[j]) ^ (1 << (seed % 8))
    const result = await browserCopies([], { index: copy })
    expect(result.notes).toHaveLength(1)
  }
})

it('keeps all the samples of a color TIFF exported to NumPy', async () => {
  const tiff = smallTiff({ width: 14, height: 9, channels: 3, bytesPerSample: 1 })
  const { npy } = await extract(tiff)
  const report = await findCopies([named('color.tif', tiff), named('color.npy', npy)])
  expect(report.failed).toEqual([])
  expect(report.links).toMatchObject([{ foundBy: 'pixels' }])
})
it('reads the EXIF date and bounds 500 damaged JPEG headers', async () => {
  const image = await photo(texture(1, 8, 8), 8, 8)
    .jpeg({ quality: 85 })
    .toBuffer({})
  const time = '2024:04:05 12:34:56'
  const app = Uint8Array.of(
    255,
    225,
    0,
    54,
    69,
    120,
    105,
    102,
    0,
    0,
    73,
    73,
    42,
    0,
    8,
    0,
    0,
    0,
    1,
    0,
    3,
    144,
    2,
    0,
    20,
    0,
    0,
    0,
    26,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...new TextEncoder().encode(time),
    0,
  )
  const input = Uint8Array.of(255, 216, ...app, ...image.subarray(2))
  const files = [named('a.jpg', input)]
  let seed = 7
  for (let i = 0; i < 500; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const data = input.slice()
    const offset = 2 + (seed % app.length)
    data[offset] = Number(data[offset]) ^ ((seed >>> 16) | 1)
    files.push(named(`b${i}.jpg`, data))
  }
  const result = await findCopies(files)
  expect(result.files[0]).toMatchObject({ name: 'a.jpg', exifDate: time, jpegQuality: 85 })
  expect(result.files.length + result.failed.length).toBe(501)
}, 20_000)
it('keeps two different photos on a common page out of a group', async () => {
  const a = texture(31, 160, 160)
  const b = texture(73, 160, 160)
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 160; x++)
      if (x < 40 || x >= 120 || y < 40 || y >= 120) b[y * 160 + x] = Number(a[y * 160 + x])
  const report = await findCopies([
    named('one.png', await photo(a, 160, 160).png().toBuffer({})),
    named('two.png', await photo(b, 160, 160).png().toBuffer({})),
  ])
  expect(report.groups).toEqual([])
  expect(report.links).toMatchObject([{ kind: 'shared' }])
})
it('matches a new input without reading the cached file again', async () => {
  const data = await photo(texture(9)).png().toBuffer({})
  const first = new File([data.slice()], 'original.png', { lastModified: 12 })
  const saved = await browserCopies([first])
  let reads = 0
  class Counted extends File {
    override slice(start?: number, end?: number, type?: string) {
      reads++
      return super.slice(start, end, type)
    }
  }
  const old = new Counted([data.slice()], 'original.png', { lastModified: 12 })
  const fresh = new File(
    [(await photo(texture(9)).jpeg({ quality: 92 }).toBuffer({})).slice()],
    'small.jpg',
  )
  const result = await browserCopies([old, fresh], { index: saved.index })
  expect(reads).toBe(0)
  expect(result.reused).toBe(1)
  expect(result.groups[0]?.names).toEqual(['original.png', 'small.jpg'])
})

it('places a cutout in the pixels of the source and skips unrelated files', async () => {
  const a = texture(3)
  const b = Uint8Array.from({ length: 98 * 90 }, (_, i) =>
    Number(a[(Math.floor(i / 98) + 10) * 144 + 116 - (i % 98)]),
  )
  const large = new File([(await photo(a).png().toBuffer({})).slice()], 'large.png')
  const small = await photo(b, 98, 90).png().toBuffer({})
  const result = await browserCopies([large], { of: small })
  expect(result.places[0]).toMatchObject({
    picture: { file: large },
    mirrored: true,
    kind: 'mirrored',
  })
  expect(result.places[0]?.box.x).toBeCloseTo(19, 0)
  expect(result.places[0]?.corners[0]?.x).toBeCloseTo(117, 0)
  const missing = await browserCopies([], { index: result.index, of: small })
  expect(missing.places).toEqual([])
  expect(missing.notes.join(' ')).toContain('No place was confirmed')
  expect(missing.notes.join(' ')).not.toContain('locate')
})

it('names locate when nothing was found and a picture is very large', async () => {
  const wide = await sharp({
    create: { width: 9000, height: 40, channels: 3, background: '#c96' },
  })
    .png()
    .toBuffer()
  const files = [new File([wide.slice()], 'scan.png')]
  const of = await photo(texture(5)).png().toBuffer({})
  const first = await browserCopies(files, { of })
  expect(first.places).toEqual([])
  expect(first.notes.join(' ')).toMatch(/9000 pixels with `locate`/)
  // The saved index still knows it.
  const again = await browserCopies(files, { index: first.index, of })
  expect(again.notes.join(' ')).toContain('9000 pixels')
})

it('says that a file holds a part of the picture that was asked for', async () => {
  const a = texture(51, 210, 190)
  const crop = (width: number, height: number) =>
    photo(
      Uint8Array.from({ length: width * height }, (_, i) =>
        Number(a[(12 + Math.floor(i / width)) * 210 + 19 + (i % width)]),
      ),
      width,
      height,
    )
  const files = [
    named('part.png', await crop(130, 126).png().toBuffer({})),
    named('other.png', await photo(texture(8)).png().toBuffer({})),
  ]
  const { places } = await findCopies(files, { of: await photo(a, 210, 190).png().toBuffer({}) })
  expect(places).toMatchObject([
    { kind: 'contains', foundBy: 'locate', box: { x: 0, y: 0, width: 130, height: 126 } },
  ])
  // The corners are those of the whole picture, so they lie outside the file.
  expect(places[0]?.corners[0]?.x).toBeCloseTo(-19, 0)
})

it('rebuilds an index of an earlier version', async () => {
  const data = smallTiff({ width: 4, height: 3, bytesPerSample: 1 })
  const files = ['a.tif', 'b.tif'].map((name) => new File([data.slice()], name))
  const { index } = await browserCopies(files)
  expect(String.fromCharCode(...index.subarray(0, 4))).toBe('CPY8')
  index[3] = 53
  const result = await browserCopies(files, { index })
  expect(result.reused).toBe(0)
  expect(result.notes).toEqual([expect.stringContaining('out of date')])
  expect(result.groups).toHaveLength(1)
})

it('joins eight parts and recovers when the newest root is cut short', async () => {
  const data = smallTiff({ width: 5, height: 6, bytesPerSample: 1 })
  const files: File[] = []
  let index = new Uint8Array()
  for (let i = 0; i < 8; i++) {
    files.push(new File([data.slice()], `${i}.tif`))
    const old = index
    const next = await browserCopies(files, { index })
    expect(next.reused).toBe(i)
    index = next.index.slice()
    if (i) expect(index.subarray(64, old.length)).toEqual(old.subarray(64))
  }
  const query = await browserCopies(files, { index, of: data })
  expect(query.places).toHaveLength(8)
  const afterCrash = await browserCopies(files, {
    index: index.subarray(0, index.length - 12),
    of: data,
  })
  expect(afterCrash.reused).toBe(7)
  expect(afterCrash.places).toEqual(query.places)
})

it('checks a new crop against the stored corners and reads only the candidate', async () => {
  const width = 210,
    height = 190
  const data = texture(51, width, height)
  const full = await photo(data, width, height).png().toBuffer({})
  const original = new File([full.slice()], 'full.png', { lastModified: 2 })
  const small = Uint8Array.from({ length: 130 * 126 }, (_, i) =>
    Number(data[(12 + Math.floor(i / 130)) * width + 19 + (i % 130)]),
  )
  const part = new File([(await photo(small, 130, 126).png().toBuffer({})).slice()], 'crop.png')
  const saved = await browserCopies([original])
  const result = await browserCopies([original, part], { index: saved.index })
  expect(result.groups[0]?.names).toEqual(['crop.png', 'full.png'])
  const next = await browserCopies([original, part], { index: result.index, of: part })
  expect(next.reused).toBe(2)
  expect(next.places.find((p) => p.picture.file === original)?.box.x).toBeCloseTo(19, 0)
})

it('finds both instances of a figure inside a scanned PDF', async () => {
  const name = 'paper.pdf'
  const input = pdf('q 1 0 0 1 0 0 cm /X Do Q q 1 0 0 1 1 0 cm /Y Do Q', gray('xy'), '', [
    gray('xy'),
  ])
  const files = [{ name, input }]
  const report = await findCopies(files)
  expect(report.failed).toEqual([])
  expect(report.groups[0]?.pictures).toEqual([
    { file: input, dataset: 0 },
    { file: input, dataset: 1 },
  ])
  expect(report.files.map((e) => e.picture)).toContainEqual({ file: input, page: 1 })
  const result = await findCopies(files, { of: { file: input, dataset: 0 } })
  expect(result.places.map((p) => p.picture)).toEqual([
    { file: input, dataset: 0 },
    { file: input, dataset: 1 },
  ])
  expect(result.places[0]).toMatchObject({
    box: { x: 0, y: 0, width: 2, height: 1 },
    share: 1,
    kind: 'identical',
  })
  const limited = await findCopies(files, { maxEntriesPerFile: 1 })
  expect(limited.notes[0]).toContain('maxEntriesPerFile')
  expect(limited.files).toHaveLength(1)
  await expect(findCopies(files, { maxEntriesPerFile: 0 })).rejects.toThrow('maxEntriesPerFile')
})

it('reads the list of frames of a stack once', async () => {
  const input = stackTiff(120, 64, movingCells(64))
  let bytes = 0
  const report = await findCopies([
    {
      name: 'stack.tif',
      input: {
        size: input.length,
        async read(offset: number, length: number) {
          bytes += length
          return input.subarray(offset, offset + length)
        },
      },
    },
  ])
  expect(report.failed).toEqual([])
  expect(report.files).toHaveLength(120)
  expect(report.notes[0]).toContain('other frames were not compared')
  // The parts that hold one frame, and not the list of all frames again.
  expect(bytes / report.files.length / input.length).toBeLessThan(1)
})

it('opens a stack with more pages than an animation can have frames', async () => {
  const input = stackTiff(1500, 16, (frame, samples) => samples.fill(frame & 255))
  expect((await inspect(input)).datasets[0]?.frames).toBe(1500)
  const result = await findCopies([named('large.tif', input)], { maxEntriesPerFile: 2 })
  expect(result.files.map((entry) => entry.picture.frame)).toEqual([0, 1])
  expect(result.notes[0]).toContain('maxEntriesPerFile')
  expect(result.truncated).toEqual([{ file: 'large.tif', read: 2 }])
  const { npy } = await extract(input, { frame: 1499 })
  expect(npy.at(-1)).toBe(1499 & 255)
})

it('compares the frames of a stack only until they show one scene', async () => {
  const paint = movingCells(192)
  const input = stackTiff(12, 192, (frame, samples) => paint(frame * 9, samples))
  const files = [{ name: 'stack.tif', input }]
  const report = await findCopies(files)
  const shots = report.links.filter((l) => l.kind === 'separate-shot')
  expect(shots).toHaveLength(12)
  expect(report.notes).toEqual([expect.stringContaining('In stack.tif, 12 pairs looked similar')])
})

it('keeps a PDF without pictures apart from the files that it cannot read', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  const index = join(folder, 'index')
  const photos = join(folder, 'photos')
  try {
    await mkdir(photos)
    await writeFile(join(photos, 'a.png'), await photo(texture(3)).png().toBuffer())
    const b = await photo(texture(4)).png().toBuffer()
    await writeFile(join(photos, 'broken.pdf'), '%PDF-1.7')
    await writeFile(join(photos, 'letter.pdf'), pdf('BT ET'))
    const first = await findCopies(photos, { index, of: b })
    expect(first.failed.map((f) => f.file)).toEqual(['broken.pdf'])
    expect(first.notes).toContain('No pictures in letter.pdf, only text or drawings.')
    expect(first.notes).toContainEqual(
      expect.stringMatching(/confirmed in 1 picture\. A photo .* probably not .* not searched\.$/),
    )
    const again = await findCopies(photos, { index, of: b })
    expect({ ...again, reused: 0 }).toEqual({ ...first, reused: 0 })
    expect(again.reused).toBe(3)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('lists a figure that it cannot read, also from the index', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const index = join(folder, '.index')
    const code = 'q .5 0 0 .5 0 0 cm /X Do Q q .5 0 0 .5 1 0 cm /Y Do Q'
    const damaged = gray('ab', '/Filter/DCTDecode')
    await writeFile(join(folder, 'paper.pdf'), pdf(code, gray('xy'), '', [damaged]))
    const of = await photo(texture(5)).png().toBuffer({})
    const failed = [
      {
        file: 'paper.pdf',
        name: 'paper.pdf#dataset=1',
        message: expect.stringMatching(/^On page 1\. ./),
      },
    ]
    for (const reused of [0, 1]) {
      const report = await findCopies(folder, { index, of })
      expect(report).toMatchObject({ places: [], truncated: [], unchecked: 0, failed, reused })
      expect(report.notes.join()).not.toContain('dataset=1')
    }
    expect(await findCopies(folder, { index })).toMatchObject({ failed, files: [{ page: 1 }] })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('goes on after a killed run, and reads only the cut files again for a higher limit', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  let clock = vi.spyOn(performance, 'now')
  try {
    const index = join(folder, '.index')
    for (const [i, name] of ['a.png', 'b.png', 'c.png'].entries())
      await writeFile(
        join(folder, name),
        await photo(texture(i + 40))
          .png()
          .toBuffer({}),
      )
    const two = 'q 1 0 0 1 0 0 cm /X Do Q q 1 0 0 1 1 0 cm /Y Do Q'
    await writeFile(join(folder, 'd.pdf'), pdf(two, gray('xy'), '', [gray('ab')]))
    // Every look at the clock finds that a minute has passed.
    let now = 0
    clock.mockImplementation(() => (now += 60_000))
    const stop = new AbortController()
    const killed = findCopies(folder, {
      index,
      signal: stop.signal,
      onProgress: ({ completed }) => completed === 2 && stop.abort(),
    })
    await expect(killed).rejects.toThrow()
    clock.mockRestore()
    const report = await findCopies(folder, { index, maxEntriesPerFile: 1 })
    expect(report.reused).toBe(2)
    expect(report.files).toHaveLength(4)
    expect(report.notes).toEqual([expect.stringContaining('maxEntriesPerFile')])
    const cut = [{ file: 'd.pdf', read: 1 }]
    expect(report.truncated).toEqual(cut)
    const of = await photo(texture(99)).png().toBuffer({})
    const nowhere = await findCopies(folder, { index, of, maxEntriesPerFile: 1 })
    expect(nowhere).toMatchObject({ places: [], failed: [], unchecked: 0, truncated: cut })
    const all = await findCopies(folder, { index })
    expect(all.truncated).toEqual([])
    expect(all.reused).toBe(3)
    expect(all.notes).toEqual([])
    expect(all.files.length).toBeGreaterThan(4)
    expect(await findCopies(folder, { index, maxEntriesPerFile: 1 })).toEqual({ ...all, reused: 4 })
    // Stopped in the middle of a file. The next run reads only its third picture.
    await rm(index)
    clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 60_000))
    const half = new AbortController()
    const inside: number[] = []
    await expect(
      findCopies(folder, {
        index,
        signal: half.signal,
        onProgress: ({ file, entries }) => {
          // Long work repeats its last event every second.
          if (file === 'd.pdf' && entries && entries !== inside.at(-1)) {
            inside.push(entries)
            if (entries === 2) half.abort()
          }
        },
      }),
    ).rejects.toThrow()
    clock.mockRestore()
    expect(inside).toEqual([1, 2])
    const read: number[] = []
    const rest = await findCopies(folder, {
      index,
      onProgress: ({ file, entries }) => {
        if (file === 'd.pdf' && entries !== undefined && entries !== read.at(-1)) read.push(entries)
      },
    })
    expect(rest).toEqual({ ...all, reused: 3 })
    expect(read).toEqual([2, 3])
  } finally {
    clock.mockRestore()
    await rm(folder, { recursive: true })
  }
})

it('lets a timer cancel a long search in memory', async () => {
  const files: ReturnType<typeof named>[] = []
  for (let i = 0; i < 60; i++)
    files.push(
      named(
        `${i}.png`,
        await photo(texture(i + 100))
          .png()
          .toUint8Array(),
      ),
    )
  const stop = new AbortController()
  let read = 0
  setTimeout(() => stop.abort(), 20)
  await expect(
    browserCopies(files, { signal: stop.signal, onProgress: () => void read++ }),
  ).rejects.toThrow()
  expect(read).toBeLessThan(60)
})

it('uses the displayed DNG and lists PSD layers as datasets', async () => {
  const planes = [0, 1, 2].map(() => new Uint8Array(12))
  const layer = {
    name: 'content',
    width: 4,
    height: 3,
    channels: [0, 1, 2].map((i) => [i, new Uint8Array(12).fill(23)] as const),
  }
  const input = makePsd({ width: 4, height: 3, planes, layers: [layer, layer] })
  const result = await findCopies([
    { name: 'layers.psd', input },
    { name: 'a.dng', input: makeDng() },
  ])
  expect(result.failed).toEqual([])
  expect(result.files[0]).toMatchObject({ format: 'dng', width: 8, height: 6 })
  expect(result.groups[0]?.pictures).toEqual([
    { file: input, dataset: 1 },
    { file: input, dataset: 2 },
  ])
})

it('selects TIFF pages by frame and reuses a browser File', async () => {
  const tiff = new Uint8ArraySink()
  await encodeTiffDocument(tiff, {
    runtime: nodeRuntime,
    options: { format: 'classic' },
    pages: [0, 1].map((i) => ({
      width: 4,
      height: 3,
      pixelFormat: 'rgb8',
      blocks: {
        async *[Symbol.asyncIterator]() {
          yield {
            x: 0,
            y: 0,
            width: 4,
            height: 3,
            stride: 12,
            format: 'rgb8' as const,
            data: new Uint8Array(36).fill(i),
          }
        },
      },
    })),
  })
  const input = new File([tiff.toUint8Array().slice()], 'stack.tif')
  const saved = await browserCopies([input])
  expect(saved.files.map((f) => f.picture.frame)).toEqual([0, 1])
  expect(saved.groups).toEqual([])
  const index = new File([saved.index.slice()], 'copies')
  const result = await browserCopies([input], { index, of: { file: input, frame: 1 } })
  expect(result.index).toBe(index)
  expect(result.reused).toBe(1)
  expect(result.places).toMatchObject([{ picture: { file: input, frame: 1 }, same: 1 }])
})

it('reports omitted candidates and lets the caller check every version', async () => {
  const data = smallTiff({ width: 8, height: 4, bytesPerSample: 1 })
  const files = Array.from({ length: 50 }, (_, i) => new File([data.slice()], `p${i}.tiff`))
  const first = await browserCopies(files, { of: data, maxChecks: 5 })
  expect(first.places).toHaveLength(5)
  expect(first.notes.join(' ')).toContain('45 candidates were not checked')
  expect(first.unchecked).toBe(45)
  const second = await browserCopies(files, { of: data, index: first.index, maxChecks: 50 })
  expect(second.places).toHaveLength(50)
  expect(second.notes).toEqual([expect.stringContaining('fresh index')])
  expect(second.unchecked).toBe(0)
  await expect(browserCopies(files, { of: data, maxChecks: 0 })).rejects.toThrow('maxChecks')
})

it('keeps photos with local movement apart even without camera metadata', async () => {
  const a = texture(731, 256, 256)
  const b = a.slice()
  for (let k = 0; k < 8; k++) {
    const shift = k % 2 ? 2 : -2
    for (let y = k * 32 + 7; y < k * 32 + 25; y++) {
      const p = y * 256 + k * 32 + 7
      b.set(a.subarray(p + shift, p + 18 + shift), p)
    }
  }
  const result = await findCopies([
    named('first.png', await photo(a, 256, 256).png().toBuffer({})),
    named('next.png', await photo(b, 256, 256).png().toBuffer({})),
  ])
  expect(result.links).toMatchObject([
    { kind: 'separate-shot', reason: expect.stringContaining('shifted') },
  ])
  expect(result.groups).toEqual([])
})

it('keeps different camera frames apart across reencoding', async () => {
  const image = photo(texture(108))
  async function shot(n: number, quality: number) {
    const jpeg = await image.jpeg({ quality }).toBuffer({})
    const exif = [
      69,
      120,
      105,
      102,
      0,
      0,
      73,
      73,
      42,
      0,
      8,
      0,
      0,
      0,
      1,
      0,
      17,
      146,
      4,
      0,
      1,
      0,
      0,
      0,
      n,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]
    return new File(
      [Uint8Array.of(255, 216, 255, 225, 0, exif.length + 2, ...exif, ...jpeg.subarray(2))],
      `${n}.jpg`,
    )
  }
  const shots = [await shot(0, 90), await shot(2, 95)]
  const first = await browserCopies(shots)
  const next = await browserCopies(shots, { index: first.index })
  for (const result of [first, next]) {
    expect(result.groups).toEqual([])
    expect(result.links).toMatchObject([
      { kind: 'separate-shot', reason: expect.stringContaining('image numbers') },
    ])
  }
})

it('opens a figure found by a crop and zooms to the same pixels', async () => {
  const { paper, crop } = await figureCrop()
  const folder = await mkdtemp(join(tmpdir(), 'papers-'))
  try {
    const path = join(folder, 'a.pdf')
    await writeFile(path, paper)
    await writeFile(join(folder, 'other.pdf'), pdf())
    const { places } = await findCopies(folder, { of: crop })
    const first = places[0]
    if (!first) throw Error('Missing figure')
    expect(first.picture).toEqual({ file: path, dataset: 0 })
    const view = await openView(first.picture, { maxEdge: 128 })
    try {
      const part = await view.zoom(first.box)
      expect(part.region).toEqual({ x: 19, y: 16, width: 128, height: 112 })
      expect(
        (await sharp(part.bytes).raw().toBuffer()).equals(await sharp(crop).raw().toBuffer()),
      ).toBe(true)
    } finally {
      await view.close()
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('reuses two listed addresses from one browser file', async () => {
  const input = pdf('q 1 0 0 1 0 0 cm /X Do Q q 1 0 0 1 1 0 cm /Y Do Q', gray('ab'), '', [
    gray('cd'),
  ])
  const file = new File([Uint8Array.from(input)], 'a.pdf')
  const list = [
    { file, dataset: 0 },
    { file, dataset: 1 },
  ]
  const first = await browserCopies(list)
  expect(first.files.map((f) => f.picture)).toEqual(list)
  const next = await browserCopies(list, { of: { file, dataset: 1 }, index: first.index })
  expect(next.reused).toBe(1)
  expect(next.places.map((p) => p.picture)).toEqual([{ file, dataset: 1 }])
  // The figure is on the only page, also when the facts come from the index.
  expect([first.files[1]?.page, next.places[0]?.page]).toEqual([1, 1])
})

it('checks a crop against all the linked versions in an updated index', async () => {
  const source = texture(27)
  const of = await sharp(source, { raw: { width: 144, height: 128, channels: 1 } })
    .extract({ left: 14, top: 21, width: 106, height: 92 })
    .png()
    .toBuffer()
  const versions = await Promise.all(
    [80, 84, 88, 91, 94, 98].map(async (quality) => {
      const bytes = await photo(source).jpeg({ quality }).toBuffer({})
      return new File([bytes.slice()], `v${quality}.jpg`)
    }),
  )
  const initial = await browserCopies(versions.slice(0, 3))
  const grouped = await browserCopies(versions, { index: initial.index })
  expect(grouped.groups[0]?.names).toHaveLength(6)
  const result = await browserCopies(versions, { index: grouped.index, of })
  expect(result.reused).toBe(6)
  expect(result.places).toHaveLength(6)
  for (const place of result.places) {
    expect(place.box.x).toBeCloseTo(14, 0)
    expect(place.box.y).toBeCloseTo(21, 0)
  }
})

it('detects an edit that preserves size and modification time in both index paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const path = join(root, 'a.png')
    const before = await photo(texture(1)).png().toBuffer({})
    const after = await photo(texture(2)).png().toBuffer({})
    expect(after.length).toBe(before.length)
    for (const files of [root, [path]]) {
      const index = join(root, typeof files === 'string' ? '.folder' : '.list')
      await writeFile(path, before)
      await utimes(path, 1, 1)
      await findCopies(files, { index })
      await writeFile(path, after)
      await utimes(path, 1, 1)
      const changed = await findCopies(files, { index, of: before })
      expect(changed.places).toEqual([])
      expect(changed.reused).toBe(0)
      expect((await findCopies(files, { index, of: after })).reused).toBe(1)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps photos in disjoint parts of one sheet in separate groups', async () => {
  const a = texture(1, 128, 128)
  const b = texture(2, 128, 128)
  const page = new Uint8Array(256 * 128)
  for (let y = 0; y < 128; y++) {
    page.set(a.subarray(y * 128, y * 128 + 128), y * 256)
    page.set(b.subarray(y * 128, y * 128 + 128), y * 256 + 128)
  }
  const pictures = await Promise.all(
    [a, b, page].map((data) =>
      photo(data, data.length / 128, 128)
        .png()
        .toBuffer({}),
    ),
  )
  const result = await findCopies(pictures)
  expect(result.links).toHaveLength(2)
  expect(result.groups).toEqual([])
})

it('does not join two pages through a picture they share', async () => {
  const crop = texture(1, 128, 128)
  const page = (seed: number) => {
    const data = texture(seed, 256, 256)
    for (let y = 0; y < 128; y++) data.set(crop.subarray(y * 128, y * 128 + 128), y * 256)
    return photo(data, 256, 256).png().toBuffer({})
  }
  const result = await findCopies([
    await photo(crop, 128, 128).png().toBuffer({}),
    await page(4),
    await page(5),
  ])
  expect(result.links.some((l) => l.kind === 'shared')).toBe(true)
  expect(
    result.groups.some((g) => g.names.includes('input-2') && g.names.includes('input-3')),
  ).toBe(false)
})

it('joins two crops that overlap when the whole photo is there too', async () => {
  const whole = texture(3, 256, 192)
  const crop = (left: number) => {
    const data = new Uint8Array(160 * 192)
    for (let y = 0; y < 192; y++)
      data.set(whole.subarray(y * 256 + left, y * 256 + left + 160), y * 160)
    return photo(data, 160, 192).png().toBuffer({})
  }
  const crops = [await crop(0), await crop(96)]
  const without = await findCopies(crops)
  expect(without.links).toMatchObject([{ kind: 'shared' }])
  expect(without.groups).toEqual([])
  const result = await findCopies([...crops, await photo(whole, 256, 192).png().toBuffer({})])
  expect(result.groups.map(({ names }) => names)).toEqual([['input-1', 'input-2', 'input-3']])
})

it('keeps pages apart when they agree in all of their overlap', async () => {
  // The figure is at the end of one page and at the start of the other.
  const figure = texture(1, 128, 128)
  const page = (seed: number, at: number) => {
    const data = texture(seed, 256, 256)
    for (let y = 0; y < 128; y++)
      data.set(figure.subarray(y * 128, y * 128 + 128), (y + at) * 256 + at)
    return photo(data, 256, 256).png().toBuffer({})
  }
  const result = await findCopies([
    await photo(figure, 128, 128).png().toBuffer({}),
    await page(4, 128),
    await page(5, 0),
  ])
  expect(
    result.groups.some((g) => g.names.includes('input-2') && g.names.includes('input-3')),
  ).toBe(false)
})

it('puts a small copy with the shot it agrees with best', () => {
  const entry = (name: string) => ({
    ...{ stamp: '', members: [], digest: name, pixels: name, hash: '' },
    facts: {
      ...{ name, picture: { file: name }, width: 100, height: 100 },
      ...{ format: 'jpeg', byteLength: 1 },
    },
    gray: { width: 1, height: 1, data: new Uint8Array(1) },
  })
  const link = (from: string, to: string, kind: CopyLink['kind'], same: number): CopyLink => ({
    ...{ from, to, kind, same, foundBy: 'hash', share: 0.8, scale: 1, turn: 0 },
    ...{ mirrored: false, inverted: false, corners: [] },
  })
  const names = ['first.jpg', 'second.jpg', 'small.jpg']
  const [first = '', second = '', small = ''] = names
  const found = groups(names.map(entry), [
    link(first, second, 'separate-shot', 0.95),
    link(small, first, 'resized', 0.93),
    link(small, second, 'resized', 1),
  ])
  expect(found.map(({ names }) => names)).toEqual([[second, small]])
})

it('opens the actual spelling of a name in both fresh and cached searches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const path = join(root, 'cafe\u0301.png')
    const index = join(root, '.index')
    const of = await photo(texture(38)).png().toBuffer({})
    await writeFile(path, of)
    const first = await findCopies(root, { index })
    expect(first.files[0]?.picture.file).toBe(path)
    const saved = await findCopies(root, { index, of })
    expect(saved.places[0]?.picture.file).toBe(path)
    expect(saved.reused).toBe(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('never returns a saved address outside the files the caller chose', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const index = join(folder, '.index')
    const of = Buffer.concat([Buffer.from('P5\n8 8\n255\n'), Buffer.alloc(64, 42)])
    await writeFile(join(folder, 'abc.pgm'), of)
    await findCopies(folder, { index })
    // A valid checksum does not mean the file belongs to this folder.
    const bytes = await readFile(index)
    const catalog = bytes.readDoubleLE(8)
    const end = 76 + bytes.readUInt32LE(68)
    bytes.write(bytes.toString('utf8', 76, end).replaceAll('abc.pgm', '../a.xy'), 76)
    bytes.writeUInt32LE(crc32(bytes.subarray(76, end + 64)), 72)
    bytes.writeUInt32LE(crc32(bytes.subarray(64, catalog)), 24)
    bytes.writeUInt32LE(crc32(bytes.subarray(0, 28)), 28)
    await writeFile(index, bytes)
    await expect(findCopies(folder, { index, of })).rejects.toThrow(/index/)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('reports folders past the depth limit even on a cached question', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const path = join(root, 'x/'.repeat(17))
    const of = await photo(texture(9)).png().toBuffer({})
    const index = join(root, '.index')
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'deep.png'), of)
    await writeFile(join(root, 'top.png'), of)
    await findCopies(root, { index })
    const result = await findCopies(root, { index, of })
    expect(result.places).toHaveLength(1)
    expect(result.failed).toMatchObject([{ message: expect.stringContaining('folder') }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('warns when browser file dates can hide an edit from a saved index', async () => {
  const bytes = (value: number) =>
    Buffer.concat([Buffer.from('P5\n8 8\n255\n'), Buffer.alloc(64, value)])
  const file = (name: string, value: number) => new File([bytes(value)], name, { lastModified: 1 })
  const { index } = await browserCopies([file('a', 0), file('b', 0)])
  const changed = [file('a', 0), file('b', 255)]
  for (const result of [
    await browserCopies(changed, { index }),
    await browserCopies(changed, { index, of: bytes(0) }),
  ]) {
    expect(result.notes.join(' ')).toContain('fresh index')
  }
  expect((await browserCopies(changed)).groups).toEqual([])
})

it('keeps the list name and reopens its path in Node', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'named-'))
  try {
    const input = join(dir, 'original.png')
    const index = join(dir, 'index')
    await writeFile(
      input,
      await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } })
        .png()
        .toBuffer(),
    )
    const files = [{ name: 'a.png', input }]
    const a = await findCopies(files, { index })
    expect(a.files).toMatchObject([{ name: 'a.png', picture: { file: input } }])
    const b = await findCopies(files, { index, of: input })
    expect(b.reused).toBe(1)
    expect(b.places).toMatchObject([{ kind: 'identical', picture: { file: input } }])
    await expect(findCopies(files, { index: input })).rejects.toThrow('index')
    await expect(findCopies([{ name: 'a.png', input: 'https://example.org/a' }])).rejects.toThrow(
      'URLs',
    )
    await expect(Reflect.apply(browserCopies, undefined, [files])).rejects.toThrow(
      'A browser cannot open a path',
    )
    await expect(Reflect.apply(inspect, undefined, [files])).rejects.toThrow('one path')
    await expect(Reflect.apply(inspect, undefined, [input, { companions: files }])).rejects.toThrow(
      'nearby files',
    )
    await expect(Reflect.apply(scan, undefined, [files])).rejects.toThrow('scanDirectory')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('counts identical misses once before trying the next picture', async () => {
  const tiny = (light: number) =>
    sharp(Uint8Array.of(0, light, 0, light), { raw: { width: 2, height: 2, channels: 1 } })
      .png()
      .toBuffer()
  const a = await tiny(150),
    b = await tiny(220)
  const checked: string[] = []
  const files = Array.from({ length: 36 }, (_, i) => ({
    name: `${String(i).padStart(2, '0')}.png`,
    input: i < 30 ? a : b,
  }))
  const of = await tiny(180)
  const partial = await findCopies(files, { of, maxChecks: 1 })
  expect(partial.unchecked).toBe(35)
  expect(partial.notes.join(' ')).toContain('35 candidates were not checked')
  expect(partial.notes.join(' ')).not.toContain('No place was confirmed')
  const result = await findCopies(files, {
    of,
    onProgress(e) {
      if (e.phase === 'verify') checked.push(e.file)
    },
  })
  expect(checked).toEqual(['00.png', '30.png'])
  expect(result.unchecked).toBe(0)
  expect(result.places).toEqual([])
})

it('keeps each sample when a crop already fits the preview bounds', async () => {
  const width = 45,
    height = 30
  const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 57)
  const png = await sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  const region = { x: 2, y: 1, width: 40, height: 26 }
  const expected = await sharp(png)
    .extract({ left: 2, top: 1, width: 40, height: 26 })
    .raw()
    .toBuffer()
  const image = await preview(png, { width: 40, height: 26, region })
  expect(await sharp(image.bytes).removeAlpha().raw().toBuffer()).toEqual(expected)
})

it('finds a small turned picture on the first check among similar pages', async () => {
  function noise(seed: number, width: number, height: number) {
    return sharp(texture(seed, width, height), { raw: { width, height, channels: 1 } })
  }
  const photo = (seed: number) => noise(seed, 36, 36).resize(400).png().toBuffer()
  const page = async (input: Uint8Array) =>
    noise(5, 210, 640)
      .composite([
        { input: await sharp(input).rotate(90).resize(80).toBuffer(), left: 80, top: 240 },
      ])
      .jpeg({ quality: 80 })
      .toBuffer()
  const of = await photo(1)
  const result = await findCopies([await page(await photo(15)), await page(of)], {
    of,
    maxChecks: 1,
  })
  expect(result.files).toMatchObject([{ name: 'input-2' }])
  expect(result.places).toMatchObject([{ kind: 'turned' }])
  const [found] = result.places
  expect(found?.turn).toBeCloseTo(90, 0)
  expect(found?.corners[0]?.x).toBeCloseTo(160, 0)
  expect(found?.corners[0]?.y).toBeCloseTo(240, 0)
  expect(result.unchecked).toBe(1)
})

it('checks a masked scan from the index and reopens it if the view is damaged', async () => {
  const { file, of } = maskedScan()
  const first = await browserCopies([file])
  const read = vi.spyOn(file, 'slice')
  const next = await browserCopies([file], { of, index: first.index })
  expect(next.places).toMatchObject([{ picture: { page: 1 }, same: 1, scale: 2 }])
  expect(read).not.toHaveBeenCalled()
  const bytes = Buffer.from(first.index)
  const root = bytes.readDoubleLE(8)
  // The scan follows the block header and one four-bit thumbnail.
  const start = 76 + bytes.readUInt32LE(68) + (64 * 64) / 2
  bytes[start] = Number(bytes[start]) ^ 1
  if (root < 1048576) bytes.writeUInt32LE(crc32(bytes.subarray(64, root)), 24)
  bytes.writeUInt32LE(crc32(bytes.subarray(0, 28)), 28)
  const repaired = await browserCopies([file], { of, index: bytes })
  expect(repaired.places).toEqual(next.places)
  expect(repaired.notes.join(' ')).toMatch(/damaged/)
  expect(read).toHaveBeenCalled()
})

it('ranks the requested page first when the scans look alike', async () => {
  const size = '/Subtype/Image/Width 128/Height 8192/BitsPerComponent 1/ColorSpace/DeviceGray'
  const image = streamObject(size, '\xff'.repeat(1024 * 128))
  const items = parts('128 0 0 8192 0 0 cm /X Do', image)
  items[1] =
    items[1]
      ?.replace('[0 0 2 1]', '[0 0 128 8192]')
      .replace('3 0 R', '3 0 R 6 0 R')
      .replace('/Count 1', '/Count 2') ?? ''
  items.push(items[2] ?? '')
  const bytes = objects(items)
  const report = await browserCopies([new File([Uint8Array.from(bytes)], 'pages.pdf')], {
    of: { file: bytes, page: 2 },
    maxChecks: 1,
  })
  expect(report.places).toMatchObject([{ picture: { page: 2 }, foundBy: 'bytes' }])
})

it('leaves room for a corner match among scans with the same layout', async () => {
  // Nine scans repeat the same grid. Only the original has the texture inside it.
  const grid = texture(12, 8, 8)
  const page = Buffer.alloc(64 * 2048, 255)
  const crop = texture(19, 64, 64)
  const source = texture(43, 240, 240)
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = y * 64 + x
      const bright = Number(grid[(y >> 3) * 8 + (x >> 3)]) > 127
      crop[i] = (Number(crop[i]) >> 1) + (bright ? 128 : 0)
    }
    source.set(crop.subarray(y * 64, y * 64 + 64), 240 * (y + 72) + 72)
  }
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 32; x++)
      page[(320 + y) * 64 + 16 + x] = Number(grid[(y >> 5) * 8 + (x >> 2)]) > 127 ? 255 : 0
  const size = '/Subtype/Image/Width 512/Height 2048/BitsPerComponent 1/ColorSpace/DeviceGray'
  const items = parts('512 0 0 2048 0 0 cm /X Do', streamObject(size, page.toString('latin1')))
  items[1] = items[1]?.replace('[0 0 2 1]', '[0 0 512 2048]') ?? ''
  const file = Uint8Array.from(objects(items))
  const scans = Array.from({ length: 9 }, (_, i) => new File([file], `${i}.pdf`))
  // Add noise to the question.
  for (let i = 0; i < crop.length; i++) crop[i] = (Number(crop[i]) * 3 + Number(source[i])) >> 2
  const of = Buffer.concat([Buffer.from('P5\n64 64\n255\n'), crop])
  const original = new File([Buffer.from('P5\n240 240\n255\n'), source], 'source.pgm')
  const report = await browserCopies([...scans, original], { of, maxChecks: 9 })
  expect(report.failed).toEqual([])
  expect(report.places.map((p) => p.picture.file)).toEqual([original])
})

it('gives no warning about pages when grouping ordinary photos', async () => {
  const images = await Promise.all(
    [1, 2].map((seed) => photo(texture(seed, 340), 340).jpeg().toBuffer({})),
  )
  const report = await findCopies(images)
  expect(report.failed).toEqual([])
  expect(report.notes).toEqual([])
})

it('does not combine pages of two paths with the same name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  try {
    const a = join(root, 'a.tif')
    const b = join(root, 'b.tif')
    await writeFile(
      a,
      stackTiff(2, 16, (i, data) => data.fill(i)),
    )
    await writeFile(
      b,
      stackTiff(2, 24, (i, data) => data.fill(i)),
    )
    const page = (input: string, frame: number) => ({ file: { name: 'same.tif', input }, frame })
    await expect(findCopies([page(a, 0), page(b, 1)])).rejects.toThrow('different name')
    expect((await findCopies([page(a, 0), page(a, 1)])).files).toHaveLength(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects stale matches when a path changes during a search', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copies-'))
  const path = join(root, 'a.tif')
  const query = join(root, '.query.tif')
  const index = join(root, '.index')
  const before = stackTiff(2, 16, (i, data) => data.fill(i))
  const after = stackTiff(2, 16, (i, data) => data.fill(i + 10))
  try {
    for (const mode of ['cached', 'list', 'query']) {
      await writeFile(path, before)
      await writeFile(query, before)
      if (mode === 'cached') await findCopies(root, { index })
      let changed = false
      const result = findCopies(mode === 'list' ? [path] : root, {
        index,
        of: { file: query, frame: 0 },
        onProgress({ phase }) {
          if (changed || phase !== (mode === 'cached' ? 'search' : 'read')) return
          changed = true
          writeFileSync(mode === 'query' ? query : path, after)
        },
      })
      await expect(result).rejects.toThrow('changed')
      expect(changed).toBe(true)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps comparing pages with a common margin after twelve partial matches', async () => {
  const input = stackTiff(6, 80, (frame, data) => {
    let seed = frame + 3
    for (let i = 0; i < data.length; i++) {
      const x = i % 80
      const y = Math.floor(i / 80)
      if (x < 39)
        data[i] =
          (Math.floor(x / 3) * 37 + Math.floor(y / 3) * 179 + Math.floor((y * x) / 133)) % 255
      else {
        seed = (seed * 48271) % 2147483647
        data[i] = seed % 256
      }
    }
  })
  const report = await findCopies([named('pages.tif', input)])
  expect(report.links.length).toBeGreaterThan(12)
  expect(report.notes).toEqual([])
})

it('finishes verification progress when one chain connects all frames', async () => {
  const paint = movingCells(96)
  const input = stackTiff(4, 96, (i, data) => {
    paint(0, data)
    data[197 * i] = 120 + i
  })
  let last = 0
  const report = await findCopies([named('chain.tif', input)], {
    onProgress(event) {
      if (event.phase === 'verify') last = event.completed
    },
  })
  expect(report.groups[0]?.names).toHaveLength(4)
  expect(report.links).toHaveLength(3)
  expect(last).toBe(6)
})

it('reports a limit on selected pages and reads the rest when it goes up', async () => {
  const file = new File([stackTiff(5, 16, (i, data) => data.fill(i))], 'pages.tif')
  const pages = [1, 3, 4].map((frame) => ({ file, frame }))
  const first = await browserCopies(pages, { maxEntriesPerFile: 1 })
  expect(first.notes[0]).toContain('maxEntriesPerFile')
  const next = await browserCopies(pages, { index: first.index, maxEntriesPerFile: 3 })
  expect(next.files.map((e) => e.picture.frame)).toEqual([1, 3, 4])
})

it('counts ink over a separate paper layer', async () => {
  const { file, of } = maskedScan(true)
  const events: number[] = []
  const first = await browserCopies([file], {
    onProgress({ page, entries }) {
      if (page && entries === 1) events.push(page)
    },
  })
  expect(events).toEqual([1])
  const again = await browserCopies([file], { of, index: first.index })
  expect(again.places).toMatchObject([{ picture: { page: 1 }, same: 1, scale: 2 }])
  expect(again.reused).toBe(1)
})

it('finds the black bars on a fax page with short cells on both edges', async () => {
  const width = 515,
    height = 2051
  const pixels = Buffer.alloc(width * height, 255)
  const data: number[] = []
  for (let y = 0; y < height; y++) {
    let row = ''
    for (let i = 0; i < 8; i++) {
      const long = (Math.floor(y / 33) * 137 + i * 431) % 719 < 313
      // Modified Huffman runs of 32 white and 32 black, or 56 white and 8 black.
      row += long ? '00011011000001101010' : '01011001000101'
      const end = y * width + (i + 1) * 64
      pixels.fill(0, end - (long ? 32 : 8), end)
    }
    data.push(...bits(`${row}1000`))
  }
  const image = streamObject(
    '/Subtype/Image/Width 515/Height 2051/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/CCITTFaxDecode/DecodeParms<</Columns 515/EncodedByteAlign true>>',
    Buffer.from(data).toString('latin1'),
  )
  const bytes = pdf('515 0 0 2051 0 0 cm /X Do', image, '/MediaBox[0 0 515 2051]')
  const of = Buffer.concat([Buffer.from('P5\n515 2051\n255\n'), pixels])
  const result = await browserCopies([new File([Uint8Array.from(bytes)], 'fax.pdf')], { of })
  expect(result.failed).toEqual([])
  expect(result.places).toMatchObject([{ picture: { page: 1 } }])
})

it('takes over the lock of a killed container whose process number is in use again', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  const index = join(folder, '.index')
  const lock = join(folder, '..index.lock')
  const marker = join(lock, `${process.ppid}-00000000-0000-4000-8000-000000000000`)
  try {
    await writeFile(join(folder, 'a.png'), await photo(texture(3)).png().toUint8Array())
    await mkdir(marker, { recursive: true })
    const waited: string[] = []
    const search = findCopies(folder, {
      index,
      onProgress(event) {
        if (!event.waiting) return
        waited.push(event.file)
        // The other writer stops touching its marker.
        const past = new Date(Date.now() - 180_000)
        utimesSync(marker, past, past)
      },
    })
    expect((await search).files).toHaveLength(1)
    expect(waited).toEqual([index])
    await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('tells a second writer why it has to wait and lets it cancel', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  const index = join(folder, 'copies.index')
  const bytes = pdf()
  const waiting: string[] = []
  let tried = false
  try {
    const result = await findCopies(
      [
        {
          name: 'paper.pdf',
          input: {
            size: bytes.length,
            async read(offset: number, length: number) {
              if (!tried) {
                tried = true
                const stop = new AbortController()
                await expect(
                  findCopies(folder, {
                    index,
                    signal: stop.signal,
                    onProgress(event) {
                      if (event.waiting) waiting.push(event.file)
                      stop.abort()
                    },
                  }),
                ).rejects.toMatchObject({ name: 'AbortError' })
              }
              return bytes.subarray(offset, offset + length)
            },
          },
        },
      ],
      { index },
    )
    expect(waiting).toEqual([index])
    expect(result.failed).toEqual([])
    expect((await findCopies(folder, { index })).failed).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('reports the page on stderr and estimates a second search only after building an index', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'copies-'))
  const path = join(folder, 'paper.pdf')
  const args = [folder, '--of', path, '--index', join(folder, '.index')]
  let now = 0,
    reading = false
  const clock = vi.spyOn(performance, 'now')
  const status = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    if (typeof line === 'string' && line.includes('0 pictures read')) {
      reading = true
      now += 600_000
    }
  })
  try {
    await writeFile(path, pdf())
    clock.mockImplementation(() => {
      if (!reading) now += 10_000
      return now
    })
    const scan = await copiesCommand(args, new AbortController().signal)
    expect(status).toHaveBeenCalledWith(expect.stringContaining('page 1'))
    expect(scan.notes.join(' ')).toContain('similar question')
    const next = await copiesCommand(args, new AbortController().signal)
    expect(next.notes.join(' ')).not.toContain('similar question')
  } finally {
    clock.mockRestore()
    status.mockRestore()
    await rm(folder, { recursive: true, force: true })
  }
})

it('checks a saved figure without reopening the PDF or dropping its pixel digest', async () => {
  const data = Buffer.from(
    Uint8Array.from({ length: 512 * 96 }, (_, i) => {
      const x = (i % 512) >> 3,
        y = i >> 12
      return (x * 17 + y * 41 + x * y * 37) & 255
    }),
  )
  const image = streamObject(
    '/Subtype/Image/Width 512/Height 96/BitsPerComponent 8/ColorSpace/DeviceGray',
    data.toString('latin1'),
  )
  const bytes = pdf('1 0 0 1 0 0 cm /X Do', image)
  const file = new File([Uint8Array.from(bytes)], 'paper.pdf')
  const of = Buffer.concat([Buffer.from('P5\n512 96\n255\n'), data])
  const first = await browserCopies([file], { of })
  // The page has 2 x 1 units and 1568 x 784 pixels. The figure is its left half.
  expect(first.places).toMatchObject([
    { picture: { dataset: 0 }, page: 1, region: { x: 0, y: 0, width: 784, height: 784 }, same: 1 },
  ])
  const read = vi.spyOn(file, 'slice')
  const again = await browserCopies([file], { of, index: first.index })
  expect(again.places).toEqual(first.places)
  expect(read).not.toHaveBeenCalled()
  const rgb = Buffer.from(
    Uint8Array.from({ length: data.length * 3 }, (_, i) => Number(data[Math.floor(i / 3)])),
  )
  const exact = await browserCopies([file], {
    of: Buffer.concat([Buffer.from('P6\n512 96\n255\n'), rgb]),
    index: first.index,
  })
  expect(exact.places[0]?.foundBy).toBe('pixels')
})

it('checks every candidate among scans before it says that a picture is nowhere', async () => {
  const strip = streamObject(
    '/Subtype/Image/Width 512/Height 4/BitsPerComponent 8/ColorSpace/DeviceGray',
    '\xff'.repeat(2048),
  )
  const paper = pdf('1 0 0 1 0 0 cm /X Do', strip)
  // Different samples give the same gray pattern. Copies of one file count once, so 36 differ.
  const tiny = (light: number) =>
    Buffer.from(`P5\n2 1\n255\n\0${String.fromCharCode(light)}`, 'latin1')
  const inputs = Array.from({ length: 512 }, (_, i) => ({
    name: `${i.toString().padStart(3, '0')}.pgm`,
    input: tiny(70 + Math.min(i, 35)),
  }))
  let checks = 0
  const result = await findCopies([...inputs, { name: 'scan.pdf', input: paper }], {
    of: tiny(180),
    onProgress({ phase }) {
      if (phase === 'verify') checks++
    },
  })
  expect(result.failed).toEqual([])
  expect(result.places).toEqual([])
  expect(checks).toBe(36)
})

it('takes bytes on a host without File, Blob and URL', async () => {
  const [one, two] = [4, 5].map((width) => smallTiff({ width, height: 3, bytesPerSample: 1 }))
  if (!one || !two) throw new Error('Missing pictures')
  async function answers(a: Uint8Array, b: Uint8Array) {
    await (await openInspection(a)).close()
    const { index, ...found } = await browserCopies([a, { name: 'two.tif', input: b }])
    const { index: _, ...again } = await browserCopies([a], { index, of: a, sheet: true })
    return { changes: await findChanges(a, b), found, again }
  }
  // The test runner itself needs URL to load a module, so the first call loads them all.
  const expected = await answers(one, two)
  for (const name of ['File', 'Blob', 'URL']) vi.stubGlobal(name, undefined)
  const actual = await answers(one, two).finally(() => vi.unstubAllGlobals())
  expect(actual).toEqual(expected)
})

it('stops at a class that the host lacks and keeps the index', async () => {
  const [one, two] = [1, 2].map((value) =>
    npyFile(
      16,
      new Uint8Array(256).map((_, i) => i * value),
    ),
  )
  if (!one || !two) throw new Error('Missing arrays')
  const inputs = [
    { name: 'a.npy', input: one },
    { name: 'b.npy', input: two },
  ]
  const { index } = await browserCopies(inputs)
  const saved = index.slice()
  await findChanges(inputs, inputs)
  async function lost(missing: string, job: () => Promise<unknown>) {
    vi.stubGlobal(missing, undefined)
    await expect(job().finally(() => vi.unstubAllGlobals())).rejects.toMatchObject({
      details: { missing },
    })
  }
  await lost('TextDecoder', () => browserCopies(inputs))
  await lost('TextDecoder', () => browserCopies([], { index }))
  await lost('TextEncoder', () => browserCopies(inputs))
  await lost('TextDecoder', () => findChanges(inputs, inputs))
  expect(index).toEqual(saved)
})
