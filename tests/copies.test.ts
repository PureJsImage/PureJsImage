import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { findCopies as browserCopies } from '../src/browser.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { copiesCommand } from '../src/copies/cli.ts'
import { createImageLibrary, findCopies } from '../src/index.ts'
import { extract } from '../src/inspect/node.ts'
import { editedPair } from './helpers/locate.ts'
import { smallTiff } from './helpers/small-tiff.ts'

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
      files: ['a.npy', 'b.tif', 'c.tif'],
      links: [
        { step: 'pixels', same: 1 },
        { step: 'bytes', same: 1 },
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
  expect(report.links).toMatchObject([{ step: 'hash', scale: 1, mirrored: false }])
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
    { from: 'b.png', step: 'locate', kind: 'mirrored', mirrored: true },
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
    expect(next.groups[0]?.files).toEqual(['a.png', 'c.png'])
    await writeFile(index, (await readFile(index)).subarray(0, 12))
    const report = await copiesCommand(
      [folder, '--index', index, '--sheet', path('out.png')],
      new AbortController().signal,
    )
    expect(report.notes[0]).toContain('Rebuilt')
    expect((await (await library.open(await readFile(path('out.png')))).metadata()).width).toBe(320)
    await writeFile(path('a.png'), await photo(texture(7)).png().toBuffer({}))
    expect((await findCopies(folder, { index })).groups).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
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
}, 1200)

it('keeps all the samples of a color TIFF exported to NumPy', async () => {
  const tiff = smallTiff({ width: 14, height: 9, channels: 3, bytesPerSample: 1 })
  const { npy } = await extract(tiff)
  const report = await findCopies([named('color.tif', tiff), named('color.npy', npy)])
  expect(report.failed).toEqual([])
  expect(report.links).toMatchObject([{ step: 'pixels' }])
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
  expect(result.files[0]).toMatchObject({ file: 'a.jpg', exifDate: time, jpegQuality: 85 })
  expect(result.files.length + result.failed.length).toBe(501)
}, 1500)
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
  expect(result.groups[0]?.files).toEqual(['original.png', 'small.jpg'])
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
    picture: { file: 'large.png' },
    mirrored: true,
    kind: 'mirrored',
  })
  expect(result.places[0]?.box.x).toBeCloseTo(19, 0)
  expect(result.places[0]?.corners[0]?.x).toBeCloseTo(117, 0)
  const missing = await browserCopies([], { index: result.index, of: small })
  expect(missing.places).toEqual([])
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
  expect(result.groups[0]?.files).toEqual(['crop.png', 'full.png'])
  const next = await browserCopies([original, part], { index: result.index, of: part })
  expect(next.reused).toBe(2)
  expect(next.places.find((p) => p.picture.file === 'full.png')?.box.x).toBeCloseTo(19, 0)
})
