import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { checkDevelopment } from '../scripts/format-check/dng.ts'
import { writerName } from '../scripts/format-check/files.ts'
import { formats } from '../scripts/format-check/formats.ts'
import { distance, Oracle, visibleRgb } from '../scripts/format-check/oracle.ts'
import { checkRegions, regions, scan } from '../scripts/format-check/pixels.ts'
import {
  damaged,
  fingerprint,
  passedTests,
  withoutVersion,
} from '../scripts/format-check/report.ts'
import { releasedText } from '../scripts/release-wording.ts'
import { ImageError } from '../src/errors.ts'

it('requires the final summary for the right family and no findings', () => {
  const summary = 'Seed 7: {\n  exr: { files: 200000, opened: 7156, findings: 0 }\n}\n'
  expect(damaged(summary, 'exr').pass).toBe(true)
  for (const log of [
    '',
    summary.slice(0, -2),
    summary.replace('200000', '199999'),
    summary.replace('findings: 0', 'findings: 1'),
    summary.replace('exr', 'psd'),
  ])
    expect(damaged(log, 'exr').pass).toBe(false)
})
it('counts one DNG writer across phones and ignores bare firmware versions', async () => {
  const f = formats.dng
  if (!f) throw Error('Missing DNG description')
  const o = new Oracle('camera.dng', Buffer.alloc(0))
  const tags = vi.spyOn(o, 'python')
  for (const maker of ['Google', 'Huawei']) {
    tags.mockReturnValue(Buffer.from(`HDR+ 1.0\n${maker}\n`))
    expect(await writerName(f, o)).toBe('HDR+')
  }
  tags.mockReturnValue(Buffer.from('15.2\nApple\n'))
  expect(await writerName(f, o)).toBe('Apple')
  tags.mockReturnValue(Buffer.from('\n\n'))
  expect(await writerName(f, o)).toBe('')
})
it('uses the exact test title and ignores skipped tests', () => {
  expect([
    ...passedTests({
      testResults: [
        {
          name: '/tests/pdf.test.ts',
          assertionResults: [
            { title: 'a', status: 'skipped' },
            { title: 'b', status: 'passed' },
          ],
        },
      ],
    }),
  ]).toEqual(['pdf.test.ts b'])
  expect([...passedTests({ testResults: [null] })]).toEqual([])
})
it('checks the guide and the corresponding manifest entries', () => {
  for (const f of Object.values(formats)) expect(fingerprint(f), f.guide).toBe(f.claims)
})
it('keeps the check of a guide when a release changes its version sentence', () => {
  for (const f of Object.values(formats)) {
    const guide = readFileSync(f.guide, 'utf8')
    const released = releasedText(guide, packageJson.version, '99.0.0')
    expect(withoutVersion(released), f.guide).toBe(withoutVersion(guide))
  }
  expect(withoutVersion('Needs a version after 0.29.0.')).toBe('Needs a version.')
  expect(withoutVersion('Reads 8 bits.')).not.toBe(withoutVersion('Reads 16 bits.'))
})
it('counts five repeatable crops on every level and notices one wrong sample', async () => {
  const read = formats.openexr?.read
  if (!read) throw Error('Missing EXR description')
  const bytes = readFileSync('tests/fixtures/exr/rgb.exr')
  const result = await scan(bytes, read, async (p, data) => {
    await checkRegions(p, data)
    data[0] = (data[0] ?? 0) ^ 1
    await expect(checkRegions(p, data)).rejects.toThrow('differs')
  })
  expect(result.error).toBe('')
  expect(result.hashes).toHaveLength(3)
  expect(regions(1, 1)).toHaveLength(5)
  expect(regions(99, 111)).toEqual(regions(99, 111))
  expect(distance(Uint8Array.of(0, 1), Uint8Array.of(2, 1))).toEqual({ max: 2, mean: 1 })
  expect(() => distance(Uint8Array.of(1), new Uint8Array())).toThrow()
})
it('refuses a huge header in every reader', async () => {
  for (const f of Object.values(formats)) {
    async function first() {
      for await (const p of f.read(await f.huge())) return p.read()[Symbol.asyncIterator]().next()
      return undefined
    }
    await expect(first(), f.guide).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  }
})
it('reads writers from bytes and bounds 512 damaged headers per parser', async () => {
  let seed = 4321
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  for (const [name, path] of Object.entries({
    htj2k: 'htj2k/tiny.jhc',
    openexr: 'exr/rgb.exr',
    psd: 'psd/32bit5x5.psb',
  })) {
    const f = formats[name]
    if (!f) throw Error(name)
    const original = readFileSync(`tests/fixtures/${path}`)
    for (let i = 0; i < 512; i++) {
      const bytes = Buffer.from(
        original.subarray(0, i % 2 ? pick(original.length) : original.length),
      )
      if (bytes.length) bytes[pick(bytes.length)] = pick(256)
      try {
        expect(typeof (await f.writer(new Oracle('Adobe Photoshop', bytes)))).toBe('string')
      } catch (e) {
        expect(e).toBeInstanceOf(ImageError)
      }
    }
  }
})

it.runIf(process.platform === 'linux')(
  'excludes resident pages inherited before exec',
  async () => {
    const { peakBytes } = await import('../scripts/format-check/peak.ts')
    const own = process.resourceUsage()
    const inherited = vi
      .spyOn(process, 'resourceUsage')
      .mockReturnValue({ ...own, maxRSS: 2 ** 34 })
    try {
      expect(peakBytes()).toBeGreaterThan(0)
      expect(peakBytes()).toBeLessThan(2 ** 44)
    } finally {
      inherited.mockRestore()
    }
  },
)

it('checks the color of partly visible PDF pixels and the whole mask', () => {
  const alpha = Uint8Array.of(0, 1)
  const ref = Uint8Array.of(0, 0, 0, 4, 5, 6)
  const { rgb, opacity } = visibleRgb(Uint8Array.of(255, 255, 255, 0, 4, 5, 7, 2), ref, alpha)
  expect(distance(rgb, ref).max).toBe(1)
  expect(distance(opacity, alpha).max).toBe(1)
  expect(() => visibleRgb(rgb, ref, alpha)).toThrow('mask dimensions')
})

it('compares both bytes of a PSD sample as one number', () => {
  const a = Uint8Array.of(0, 255, 0, 0)
  const b = Uint8Array.of(1, 0, 0, 0)
  expect(distance(a, b, true)).toEqual({ max: 1, mean: 0.5 })
})

it('checks all PSD alpha bits even when colors can round', async () => {
  const { alphaMatches } = await import('../scripts/format-check/psd.ts')
  for (const depth of [4, 8]) {
    const p = {
      name: 'layer',
      width: 1,
      height: 1,
      level: 0,
      depth,
      type: depth === 4 ? 'rgba8' : 'rgba16',
      read: async function* () {},
    }
    const ref = new Uint8Array(depth)
    const pixels = ref.slice()
    pixels[0] = 1
    expect(alphaMatches(p, pixels, ref)).toBe(true)
    pixels[depth - 1] = 1
    expect(alphaMatches(p, pixels, ref)).toBe(false)
  }
})

it('compares irreversible HTJ2K at the sample depth and requires exact reversible samples', async () => {
  const o = new Oracle('', Buffer.alloc(0))
  await o.ht()
  const p = {
    name: 'image',
    width: 1,
    height: 1,
    level: 0,
    depth: 2,
    type: 'uint16',
    read: async function* () {},
  }
  for (const reversible of [0, 1]) {
    vi.spyOn(o, 'python').mockReturnValue(Buffer.from([reversible, 0, 255]))
    await o.compare?.(p, Uint8Array.of(1, 0))
  }
  expect(o.results.map((r) => [r.max, r.pass])).toEqual([
    [1, true],
    [1, false],
  ])
})

it('counts the programs that wrote the test files by contents', async () => {
  for (const [family, names] of Object.entries({
    psd: { 'ordinary_normal.psd': 'psd-tools', 'gimp.psd': 'GIMP', 'im.psd': 'ImageMagick' },
    openexr: {
      'ffmpeg.exr': 'lavc',
      'gimp.exr': 'GIMP',
      'im.exr': 'ImageMagick',
      'tiled.exr': 'OpenEXR tiled RGBA',
      'uint.exr': 'imagecodecs',
    },
    htj2k: { 'tiles.jhc': 'Python tile writer' },
  })) {
    const f = formats[family]
    if (!f) throw Error(family)
    for (const [name, writer] of Object.entries(names)) {
      const o = new Oracle('untitled', readFileSync(`tests/fixtures/format-check/${name}`))
      expect(await writerName(f, o)).toBe(writer)
    }
  }
})

it('checks the last cropped DNG sample across row blocks with one level of rounding', async () => {
  const oracle = new Oracle('camera.dng', Buffer.alloc(0))
  vi.spyOn(oracle, 'python').mockReturnValue(Buffer.alloc(33 * 33 * 3))
  for (const change of [1, 2]) {
    await checkDevelopment(oracle, {
      name: 'raw',
      width: 34,
      height: 2,
      depth: 3,
      level: 0,
      type: 'rgb8',
      async *read() {
        const data = new Uint8Array(104)
        yield { data, width: 34, height: 1, stride: 104 }
        data[101] = change
        yield { data, width: 34, height: 1, stride: 104 }
      },
    })
  }
  expect(oracle.results.map((r) => r.pass)).toEqual([true, false])
})
