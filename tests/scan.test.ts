import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { findChanges } from '../src/changes/node.ts'
import { convert, convertMany, explainConvert } from '../src/convert/node.ts'
import { findCopies, locate } from '../src/index.ts'
import {
  inspect,
  type NamedInput,
  readPoint,
  scan,
  selectInput,
  thumbnailSelection,
} from '../src/inspect/index.ts'
import { scanDirectory, scanToFile } from '../src/inspect/node.ts'
import { scanCommand } from '../src/inspect/scan-cli.ts'
import { encodeGsf } from '../src/scientific/formats/gsf.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { damagedJpeg } from './helpers/damaged-jpeg.ts'

const fixture = 'tests/fixtures/scientific-containers/'
const text = (value: string) => new TextEncoder().encode(value)
const header = (bands: number) =>
  text(
    `ENVI\nsamples = 2\nlines = 1\nbands = ${bands}\nfile type = ENVI Standard\ninterleave = bsq\ndata type = 1\nbyte order = 0\n`,
  )
const surface = (n: number, scale = 3) =>
  encodeGsf({
    width: 3,
    height: 2,
    xReal: scale,
    yReal: 2,
    xyUnit: 'm',
    valueUnit: 'V',
    values: Float32Array.from({ length: 6 }, (_, i) => n + i),
  })
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

async function thumbnailInode(path: string) {
  const file = await open(path, 'r')
  try {
    return (await file.stat({ bigint: true })).ino
  } finally {
    await file.close()
  }
}

const paths: string[] = []
async function folder() {
  const parent = await mkdtemp(join(tmpdir(), 'pji-scan-'))
  paths.push(parent)
  const root = join(parent, 'input')
  await mkdir(root)
  const output = join(parent, 'report.json')
  return {
    root,
    parent,
    output,
    contactSheet: join(parent, 'sheet.png'),
    thumbs: `${output}.thumbs`,
  }
}
afterEach(async () => {
  for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true })
})

describe('portable collection inspection', () => {
  it('groups by actual sibling evidence, records band and calibration changes and reopens only selected inputs', async () => {
    const files: NamedInput[] = [
      { name: 'set α/map.hdr', input: header(2) },
      { name: 'set α/map.bin', input: Uint8Array.of(5, 6, 7, 8) },
      { name: 'set β/map.hdr', input: header(1) },
      { name: 'set β/map.bin', input: Uint8Array.of(2, 3) },
      { name: 'set γ/map.hdr', input: header(2) },
      { name: 'set δ/map.hdr', input: header(1) },
      { name: 'set δ/map', input: Uint8Array.of(2, 3) },
      { name: 'set δ/map.raw', input: Uint8Array.of(4, 5) },
      { name: 'broken.gsf', input: text('Gwyddion Simple Field 1.0\nXRes=2') },
      { name: 'a.gsf', input: surface(3) },
      { name: 'b.gsf', input: surface(9, 6) },
      { name: '<unrelated>.txt', input: text('Hello') },
    ]
    const result = await scan(files)
    expect(result).toEqual(await scan([...files].reverse()))
    expect(result.summary).toMatchObject({ groups: 8, files: 12, open: 4, verifiedFiles: 12 })
    const get = (primary: string) => result.entries.find((e) => e.primary === primary)
    expect(get('set α/map.hdr')?.members.map((m) => m.role)).toEqual(['header', 'data'])
    expect(get('set β/map.hdr')?.differences).toContain('bands')
    expect(get('set γ/map.hdr')).toMatchObject({
      status: 'missing-companion',
      datasets: [{ width: 2, channels: 2, operations: [] }],
    })
    expect(get('set δ/map.hdr')?.status).toBe('ambiguous')
    expect(get('b.gsf')?.differences).toEqual(['calibration'])
    expect(get('broken.gsf')?.status).toBe('malformed')
    expect(get('<unrelated>.txt')?.status).toBe('unsupported')
    const { input, ...options } = selectInput(files, 'set α/map.hdr')
    expect(await readPoint(input, { ...options, x: 1, y: 0, channel: 1 })).toMatchObject({
      value: 8,
    })
    expect(() => selectInput(files, 'set α/../map.bin')).toThrow()
    expect(() => selectInput(files, 'missing/map.bin')).toThrow()
  })

  it('requires the imzML binary with the correct UUID and rejects two candidates', async () => {
    const main = { name: 'run/ions.imzML', input: await readFile(`${fixture}ions.imzML`) }
    const binary = { name: 'run/ions.ibd', input: await readFile(`${fixture}ions.ibd`) }
    expect((await scan([main, binary])).entries).toMatchObject([
      { status: 'open', members: [{ role: 'index' }, { role: 'ibd' }] },
    ])
    expect((await scan([main])).entries[0]?.status).toBe('missing-companion')
    const changed = Uint8Array.from(binary.input)
    changed[0] = (changed[0] ?? 0) ^ 1
    expect((await scan([main, { ...binary, input: changed }])).entries[0]?.status).toBe('malformed')
    expect((await scan([main, binary, { ...binary, name: 'run/ions.IBD' }])).entries).toMatchObject(
      [{ status: 'ambiguous', code: 'MULTIPLE_COMPANIONS' }],
    )
  })

  it('uses all store members for identity and opens an actual pinned OME-Zarr chunk', async () => {
    const { root } = await folder()
    const store = 'idr0001-2551-C3-0-v0.4'
    await cp(`tests/fixtures/scientific-ome-zarr/${store}`, join(root, store), { recursive: true })
    const inventory = await scanDirectory(root)
    expect(inventory.summary).toMatchObject({ files: 8, groups: 1, open: 1 })
    const entry = inventory.entries[0]
    if (!entry) throw new Error('Missing OME-Zarr')
    expect(entry.primary).toBe(`${store}/.zgroup`)
    expect(entry.members).toHaveLength(8)
    expect(thumbnailSelection(entry, 80)).toMatchObject({ at: { c: 0, z: 7 }, level: 4 })
    const files = await Promise.all(
      entry.members.map(async ({ path }) => ({
        name: path,
        input: await readFile(join(root, path)),
      })),
    )
    const { input, ...options } = selectInput(files, entry.primary)
    expect((await inspect(input, options)).datasets).toEqual(entry.datasets)
    const point = await readPoint(input, { ...options, level: 4, x: 3, y: 2, at: { c: 0, z: 0 } })
    expect(point.valid).toBe(true)
    expect(point.value).toBeGreaterThan(0)
  })

  it('rejects unsafe, duplicate and excessive selections, handles read failures and keeps large sources bounded', async () => {
    const item = { name: 'a', input: surface(0) }
    for (const name of [
      '../outside',
      'a//b',
      '/tmp/file',
      'C:/bad',
      'a\\\\b',
      'https://host/example',
      'a/./b',
    ])
      await expect(scan([{ ...item, name }])).rejects.toThrow()
    await expect(
      scan([
        { ...item, name: 'é' },
        { ...item, name: 'e\u0301' },
      ]),
    ).rejects.toThrow(/duplicate/i)
    await expect(scan(Array.from({ length: 8193 }, () => item))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    let bytes = 0
    const huge = {
      name: 'huge',
      input: {
        size: 2 ** 38,
        async read(_offset: number, length: number) {
          bytes += length
          return new Uint8Array(length)
        },
      },
    }
    const unreadable = {
      name: 'denied',
      input: {
        size: 32,
        async read(): Promise<Uint8Array> {
          throw new Error('cannot read')
        },
      },
    }
    const result = await scan([huge, item, unreadable])
    expect(result.summary).toMatchObject({ files: 3, open: 1, verifiedFiles: 1, skipped: 1 })
    expect(result.skipped).toEqual([{ path: 'denied', reason: 'unreadable' }])
    expect(bytes).toBeLessThan(1048576)
    await expect(scan([huge], { strict: true })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(scan([item], { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('read-only discovery and explicitly requested scan outputs', () => {
  it('maps a world file and optional projection, and refuses conflicting sidecars', async () => {
    const image = {
      name: 'map/a.jpg',
      input: await readFile('docs-astro/public/demo-data/old-faithful.jpg'),
    }
    const world = { name: 'map/a.jgw', input: text('1\n0\n0\n-1\n-20\n30\n') }
    const prj = { name: 'map/a.prj', input: text('GEOGCS["WGS 84",AUTHORITY["EPSG","4326"]]') }
    expect((await scan([image, world, prj])).entries).toMatchObject([
      {
        status: 'open',
        reader: { id: 'purejsimage/geo/world-file' },
        members: [{ role: 'primary' }, { role: 'world' }, { role: 'projection' }],
        datasets: [{ spatialReference: { pixelToWorld: [1, 0, -20.5, 0, -1, 30.5] } }],
      },
    ])
    expect((await scan([image, world, { ...world, name: 'map/a.wld' }])).entries).toMatchObject([
      { status: 'ambiguous' },
    ])
    expect((await scan([image, { ...world, name: 'other/a.jgw' }])).summary.groups).toBe(2)
  })

  it('stops after one durable thumbnail, reuses only verified work and invalidates each changed dependency', async () => {
    const { root, output, thumbs, contactSheet } = await folder()
    await writeFile(join(root, 'a.gsf'), surface(0))
    await writeFile(join(root, 'b.gsf'), surface(10))
    await writeFile(join(root, 'c.gsf'), surface(20, 6))
    await writeFile(join(root, 'd.hdr'), header(2))
    await writeFile(join(root, 'd.bin'), Uint8Array.of(10, 20, 30, 40))
    const options = {
      output,
      contactSheet,
      width: 32,
      thumbnails: true,
    }
    const point = { x: 2, y: 1, reference: 'a.gsf' }
    const controller = new AbortController()
    await expect(
      scanToFile(root, {
        ...options,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    const thumb = join(thumbs, `${digest('a.gsf')}.png`)
    const first = await thumbnailInode(thumb)
    expect(await readdir(thumbs)).toHaveLength(2)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    const resume = { ...options, resume: true }
    expect(await scanToFile(root, resume)).toMatchObject({
      thumbnails: 4,
      reused: { inspections: 4, thumbnails: 1 },
      overview: { shown: 4 },
    })
    expect(await thumbnailInode(thumb)).toBe(first)
    expect(await scanToFile(root, { ...resume, point })).toMatchObject({
      samples: 2,
      reused: { inspections: 0, thumbnails: 4 },
    })
    const initial = await readFile(output, 'utf8')
    const inventory: unknown = JSON.parse(initial)
    expect(inventory).toMatchObject({
      products: [
        {
          primary: 'a.gsf',
          point: { value: 5, unit: 'V' },
          cell: { cell: 0, area: { width: 32 } },
        },
        { primary: 'b.gsf', point: { value: 15 } },
        { primary: 'c.gsf', pointIssue: expect.stringContaining('calibration') },
        { primary: 'd.hdr', at: { channel: 0 } },
      ],
    })
    expect(initial).not.toContain(root)
    expect((await scanToFile(root, { ...resume, point })).reused).toEqual({
      inspections: 0,
      thumbnails: 4,
    })
    expect(await readFile(output, 'utf8')).toBe(initial)
    await writeFile(join(root, 'd.bin'), Uint8Array.of(10, 23, 30, 40))
    expect((await scanToFile(root, resume)).reused).toEqual({ inspections: 3, thumbnails: 3 })
    await writeFile(join(root, 'd.hdr'), new TextDecoder().decode(header(2)).replace('bsq', 'bip'))
    expect((await scanToFile(root, resume)).reused).toEqual({ inspections: 3, thumbnails: 3 })
    await unlink(thumb)
    expect((await scanToFile(root, resume)).reused).toEqual({ inspections: 4, thumbnails: 3 })
    expect((await scanToFile(root, { ...resume, width: 64 })).reused).toEqual({
      inspections: 4,
      thumbnails: 0,
    })
    expect(await readdir(thumbs)).toHaveLength(5)
    await writeFile(thumb, 'another file')
    await expect(scanToFile(root, resume)).rejects.toThrow(/edited/)
    expect(await readFile(thumb, 'utf8')).toBe('another file')
  })

  it('rejects a report if a source changes during a run', async () => {
    const { root, output } = await folder()
    const path = join(root, 'input.gsf')
    await writeFile(path, surface(5))
    await expect(
      scanToFile(root, {
        output,
        thumbnails: true,
        onProgress() {
          writeFileSync(path, surface(200, 200))
        },
      }),
    ).rejects.toThrow(/input changed/)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await scanToFile(root, { output, thumbnails: true, resume: true })).reused).toEqual({
      inspections: 0,
      thumbnails: 0,
    })
  })

  it('never writes to a source, follows report paths or adopts relocated output', async () => {
    const { root, parent, output, contactSheet } = await folder()
    const source = join(root, 'a.gsf')
    const original = surface(12)
    await writeFile(source, original)
    await writeFile(join(root, '.hidden'), original)
    const signal = new AbortController().signal
    const report = await scanCommand([root], signal)
    expect(report).toMatchObject({ skipped: [{ reason: 'hidden' }], summary: { files: 1 } })
    expect(await readdir(parent)).toEqual(['input'])
    await expect(scanCommand([root, '--resume'], signal)).rejects.toThrow(/output/)
    await expect(scanCommand([root, '--input', root], signal)).rejects.toThrow(/one input/)
    await expect(scanToFile(root, { output: join(root, 'out.json') })).rejects.toThrow(/outside/)
    await expect(scanToFile(root, { output, contactSheet: join(root, 'x.png') })).rejects.toThrow(
      /next to/,
    )
    await scanCommand([root, '--output', output], signal)
    await expect(scanToFile(root, { output })).rejects.toThrow(/resume/)
    expect(
      await scanCommand(
        [root, '--output', output, '--resume', '--contact-sheet', contactSheet],
        signal,
      ),
    ).toMatchObject({ reused: { inspections: 1 }, overview: { shown: 1 } })
    const copy = join(parent, 'copy')
    await mkdir(copy)
    await cp(join(parent, '.report.json.scan'), join(copy, '.report.json.scan'), {
      recursive: true,
    })
    await expect(
      scanToFile(root, { resume: true, output: join(copy, 'report.json') }),
    ).rejects.toThrow(/different directory/)
    const altered = JSON.stringify({ products: [{ thumbnail: { path: source } }] })
    await writeFile(output, altered)
    await expect(scanToFile(root, { output, resume: true })).rejects.toThrow(/edited/)
    expect(await readFile(output, 'utf8')).toBe(altered)
    expect(Uint8Array.from(await readFile(source))).toEqual(original)
  })

  it.skipIf(process.platform === 'win32')(
    'skips linked inputs and refuses linked output files and folders',
    async () => {
      const { root, parent, output, thumbs } = await folder()
      const target = join(parent, 'outside')
      await writeFile(target, 'unchanged')
      await symlink(target, join(root, 'linked'))
      await symlink(parent, join(root, 'cycle'))
      await writeFile(join(root, 'safe.gsf'), surface(1))
      const result = await scanDirectory(root)
      expect(result.summary).toMatchObject({ skipped: 2, files: 1 })
      expect(result.skipped.map((item) => item.reason)).toEqual(['symlink', 'symlink'])
      await symlink(target, output)
      await expect(scanToFile(root, { output })).rejects.toThrow()
      await unlink(output)
      await scanToFile(root, { output, thumbnails: true })
      const thumb = join(thumbs, `${digest('safe.gsf')}.png`)
      await unlink(thumb)
      await symlink(target, thumb)
      await expect(scanToFile(root, { output, thumbnails: true, resume: true })).rejects.toThrow()
      await symlink(root, join(parent, 'alias'))
      await expect(
        scanToFile(root, { output: join(parent, 'alias', 'unsafe.json') }),
      ).rejects.toThrow()
      expect(await readFile(target, 'utf8')).toBe('unchanged')
    },
  )
})

it('marks a damaged thumbnail on the sheet and on resume', async () => {
  const { root, output, contactSheet } = await folder()
  await writeFile(join(root, 'cut.jpg'), await damagedJpeg())
  for (const resume of [false, true]) {
    const result = await scanToFile(root, {
      output,
      contactSheet,
      resume,
      thumbnails: true,
      width: 32,
    })
    expect(result.issues).toBe(1)
    expect(JSON.parse(await readFile(output, 'utf8'))).toMatchObject({
      products: [{ previewIssue: expect.stringContaining('damaged') }],
    })
    expect(PNG.sync.read(await readFile(contactSheet)).data[0]).toBe(248)
  }
})

it('warns about repaired pixels in copies and refuses to match them as edits', async () => {
  const input = await damagedJpeg()
  const { files } = await findCopies([{ name: 'a.jpg', input }])
  expect(files[0]?.note).toContain('damaged')
  const report = await findChanges(input, input.subarray(0, -1))
  expect(report).toMatchObject({
    failed: [
      { message: expect.stringContaining('damaged') },
      { message: expect.stringContaining('damaged') },
    ],
  })
  await expect(locate(input, { in: input })).rejects.toThrow('damaged')
})

it('identifies rejected uploads from the header across inspection, conversion and a managed refusal', async () => {
  const { root } = await folder()
  const samples = [
    ['empty', ''],
    ['text', 'no image here'],
    ['html', '<html>'],
    ['svg', '<svg width="1" height="1"/>'],
    ['archive', 'PK\x03\x04\x14\0\0\0'],
    ['compound', '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'],
    ['audio', 'RIFF\x24\0\0\0WAVE'],
    ['video', 'RIFF\x24\0\0\0AVI '],
    ['media', '\0\0\0\x14ftypisom\0\0\0\0mp42'],
    ['unknown', '\0\xff\x81'],
  ] as const
  const recipe = { format: 'png' } as const
  const song = Buffer.from('ID3\x03\0\0\0\0\0\0', 'latin1')
  await expect(convert(song, recipe)).rejects.toMatchObject({ details: { input: 'audio' } })
  for (const [input, header] of samples) {
    const file = Buffer.from(header, 'latin1')
    await writeFile(join(root, `${input}.jpg`), file)
    const details = { input }
    expect(await inspect(file), input).toMatchObject({ details })
    await expect(convert(file, recipe)).rejects.toMatchObject({ details })
    await expect(convertMany(file, { one: recipe })).rejects.toMatchObject({ details })
    await expect(explainConvert(file, recipe)).rejects.toMatchObject({ details })
    await expect(
      convert(file, recipe, {
        maxManagedBytes: 1 << 24,
        sink: new Uint8ArraySink(),
      }),
    ).rejects.toMatchObject({
      details: { input, bytesWritten: 0 },
    })
  }
  await expect(
    convert(Buffer.from('<svg width="1" height="1"/>'), recipe, { maxManagedBytes: 1 << 24 }),
  ).rejects.toThrow(/Import rasterizeSvg.*The SVG reader has no managed memory bound/)
  const { entries } = await scanDirectory(root)
  expect(entries).toHaveLength(samples.length)
  for (const entry of entries) expect(entry.details?.input).toBe(entry.primary.slice(0, -4))
})
