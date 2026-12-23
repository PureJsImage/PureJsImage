import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runMany as runInBrowser } from '../src/blocks/index.ts'
import { openImage, run, runMany } from '../src/blocks/node.ts'
import { findCopies } from '../src/copies/node.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'
import { gray, pdf } from './helpers/pdf.ts'
import { fixture } from './helpers/second-image.ts'

const [width, height] = [24, 16]
/** A dark image with `index % 5 + 1` bright squares of 2 by 3 pixels. */
function squares(index: number) {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
  const data = new Uint8Array(head.length + width * height)
  data.set(head)
  for (let square = 0; square <= index % 5; square++)
    for (let row = 4; row < 7; row++)
      data.fill(
        200,
        head.length + row * width + 4 * square + 1,
        head.length + row * width + 4 * square + 3,
      )
  return data
}
const steps = [{ threshold: { above: 100 } }, { objects: {} }]
const program = { version: 1, steps } as const
const good = Array.from({ length: 200 }, (_, index) => index)
const nameOf = (index: number) => `${index % 2 ? 'odd/' : ''}${String(index).padStart(3, '0')}.pgm`
const expected = good
  .flatMap((index) => Array.from({ length: (index % 5) + 1 }, () => nameOf(index)))
  .sort()

describe('runMany', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-many-'))
    await mkdir(join(folder, 'odd'))
    await Promise.all([
      ...good.map((index) => writeFile(join(folder, nameOf(index)), squares(index))),
      writeFile(join(folder, '100-bad.pgm'), squares(4).subarray(0, 60)),
    ])
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('measures pictures by their address, whatever picture the program was made with', async () => {
    const path = join(folder, 'odd/figures.bin')
    const twice = 'q 1 0 0 1 0 0 cm /X Do Q q 1 0 0 1 1 0 cm /Y Do Q'
    // The first figure has the gray values 0 and 100, the second 200 and 100.
    await writeFile(path, pdf(twice, gray('\0\x64'), '', [gray('\xc8\x64')]))
    const addresses = [0, 1].map((dataset) => ({ file: path, dataset }))
    const mean = openImage(path, { dataset: 1 }).gray().statistics()
    const table = await runMany([...addresses, { file: path, page: 1 }], mean)
    expect(table.failed).toEqual([])
    const names = [0, 1].map((dataset) => `${path}#dataset=${dataset}`)
    expect(table.rows().map((row) => row.file)).toEqual([...names, `${path}#page=1`])
    expect(table.rows().map((row) => row.mean)).toEqual([50, 150, 100])
    // Each file keeps a program that gives the same row again.
    for (const [index, { program }] of table.results.entries())
      expect((await run(path, program).table()).row(0).mean).toBe([50, 150, 100][index])
    // One address, one under a name, and one for a saved program.
    expect((await runMany(addresses[0] ?? '', mean)).column('mean')).toEqual(Float64Array.of(50))
    const named = await runMany([{ name: 'first', input: addresses[0] ?? '' }], mean)
    expect(named.rows()[0]).toMatchObject({ file: 'first', mean: 50 })
    expect((await run(addresses[0] ?? '', mean.toJSON()).table()).row(0).mean).toBe(50)
    // What a search finds goes straight on.
    const { places } = await findCopies([path], { of: addresses[1] ?? '' })
    const found = await runMany(
      places.map(({ picture }) => picture),
      mean,
    )
    expect(found.rows().map((row) => row.mean)).toContain(150)
    await expect(runMany([{ file: path, dataset: -1 }], mean)).rejects.toThrow('dataset')
    await rm(path)
  })

  it('keeps file names distinct when a name includes a number', async () => {
    const images = ['scan', 'scan', 'scan (2)'].map((name, i) => ({ name, input: squares(i) }))
    const table = await runMany(images, program)
    expect(table.results.map(({ file }) => file)).toEqual(['scan', 'scan (3)', 'scan (2)'])
  })

  it('makes one table of a folder with 200 files and goes on after a bad one', async () => {
    const table = await runMany(folder, program)
    expect(table.columns.slice(0, 2).map(({ name }) => name)).toEqual(['file', 'label'])
    expect(
      table
        .rows()
        .map(({ file }) => file)
        .sort(),
    ).toEqual(expected)
    expect(new Set(table.rows().map(({ area }) => area))).toEqual(new Set([6]))
    expect(table.failed).toMatchObject([{ file: '100-bad.pgm', code: 'INVALID_INPUT' }])
    expect(table.report).toMatch(
      /^201 files: 200 read, 1 failed\. 600 rows\.\nFAILED 100-bad\.pgm: /u,
    )
    expect(table.toCSV().split('\r\n')[1]).toMatch(/^000\.pgm,1,/u)
    expect(table.toJSON()).toMatchObject({ exact: true, failed: table.failed })
  })

  it('skips the other files of a folder, and none that was named by hand', async () => {
    const mixed = join(folder, '..', `${basename(folder)}-mixed`)
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16)
    const contents = {
      'a.pgm': squares(1),
      'broken.jpg': 'no picture',
      'cut.jpg': jpeg,
      'notes.txt': 'Plate 7, 20 degrees',
      'sub/run.py': 'print(1)',
      'sub/unknown.tif': 'no picture',
    }
    const names = Object.keys(contents)
    try {
      await mkdir(join(mixed, 'sub'), { recursive: true })
      await Promise.all(
        Object.entries(contents).map(([name, data]) => writeFile(join(mixed, name), data)),
      )
      await symlink(join(mixed, 'a.pgm'), join(mixed, 'link.pgm'))
      const table = await runMany(mixed, program)
      const failed = ['broken.jpg', 'cut.jpg', 'sub/unknown.tif']
      expect(table.failed.map(({ file }) => file)).toEqual(failed)
      expect(table.results.map(({ file }) => file)).toEqual(['a.pgm'])
      const others = [
        { file: 'notes.txt', reason: 'no-image' },
        { file: 'sub/run.py', reason: 'no-image' },
      ]
      expect(table.skipped).toEqual([{ file: 'link.pgm', reason: 'symlink' }, ...others])
      expect(table.report).toMatch(/^4 files: 1 read, 3 failed\. 2 rows\.\n/u)
      expect(table.report).toContain(
        '3 other files were skipped: link.pgm (symlink); notes.txt; sub/run.py.',
      )

      // A page gives the files of a chosen folder with their paths.
      const files = Object.entries(contents).map(([name, data]) => {
        const file = new File([data], basename(name))
        return Object.defineProperty(file, 'webkitRelativePath', { value: `plate/${name}` })
      })
      const chosen = await runInBrowser(files, program)
      expect(chosen.failed.map(({ file }) => file)).toEqual(failed.map((name) => `plate/${name}`))
      expect(chosen.skipped.map(({ file }) => file)).toEqual([
        'plate/notes.txt',
        'plate/sub/run.py',
      ])

      const byHand = await runMany(
        names.map((name) => join(mixed, name)),
        program,
      )
      expect(byHand.skipped).toEqual([])
      expect(byHand.failed).toHaveLength(5)
    } finally {
      await rm(mixed, { recursive: true, force: true })
    }
  })

  it('gives the same rows from a list, from a chain and from browser files', async () => {
    const some = [3, 100, 4]
    const bad = squares(4).subarray(0, 60)
    const paths = [join(folder, nameOf(3)), join(folder, '100-bad.pgm'), join(folder, nameOf(4))]
    const listed = await runMany(paths, program)
    const chain = openImage(paths[1] ?? '')
      .threshold({ above: 100 })
      .objects()
    const blobs = some.map(
      (index) => new File([index === 100 ? bad : squares(index)], nameOf(index)),
    )
    const inBrowser = await runInBrowser(blobs, program)
    const numbers = (table: typeof listed) => table.rows().map(({ file: _, ...row }) => row)
    expect(numbers(listed)).toHaveLength(9)
    expect(numbers(await runMany(paths, chain))).toEqual(numbers(listed))
    expect(numbers(inBrowser)).toEqual(numbers(listed))
    expect(inBrowser.failed).toEqual([{ ...listed.failed[0], file: '100.pgm' }])
    expect(new Set(inBrowser.rows().map(({ file }) => file))).toEqual(
      new Set(['odd/003.pgm', '004.pgm']),
    )
  })

  it('runs at every position of an axis', async () => {
    const stack = await fixture('stack.tif')
    const mean = { version: 1, open: { at: { channel: 1 } }, steps: [{ statistics: {} }] } as const
    const table = await runMany(stack, mean, { each: 'z' })
    expect(table.columns[0]).toEqual({ name: 'z', values: Uint32Array.of(0, 1, 2, 3, 4) })
    // NumPy: tifffile.imread('stack.tif')[1].mean(axis=(1, 2))
    const numpy = [870.021484375, 1174.2610677083333, 1280.7532552083333, 1184.5065104166667]
    for (const [z, value] of [...numpy, 914.689453125].entries())
      expect(table.column('mean')[z]).toBeCloseTo(value, 9)
    expect(table.results[2]).toMatchObject({ position: 2, program: { open: { at: { z: 2 } } } })

    // Describe the same five planes as times instead of depths.
    const series = Buffer.from(stack)
      .toString('latin1')
      .replace('XYZCT', 'XYTCZ')
      .replace('SizeZ="5"', 'SizeZ="1"')
      .replace('SizeT="1"', 'SizeT="5"')
    const times = await runInBrowser(
      [new File([Buffer.from(series, 'latin1')], 'times.ome.tif')],
      mean,
      { each: 'time' },
    )
    expect(times.rows()).toEqual(
      table.rows().map(({ z, ...row }) => ({ file: 'times.ome.tif', time: z, ...row })),
    )

    const two = [{ name: 'a, b', input: stack }, stack]
    const both = await runMany(two, mean, { each: 'z' })
    expect(both.rows().map(({ file, z }) => `${file} ${z}`)[5]).toBe('image 2 0')
    expect(both.toCSV().split('\r\n')[1]).toMatch(/^"a, b",0,/u)
  })

  it('runs on every frame of an animation', async () => {
    const gif = syntheticAnimatedGif()
    const mean = { version: 1, steps: [{ statistics: { component: 0 } }] } as const
    const table = await runMany(gif, mean, { each: 'frame' })
    const means = await Promise.all(
      table.rows().map(async ({ frame }) => {
        const { data, info } = await sharp(gif, { page: Number(frame) })
          .raw()
          .toBuffer({ resolveWithObject: true })
        const red = data.filter((_, i) => i % info.channels === 0)
        return red.reduce((sum, value) => sum + value, 0) / red.length
      }),
    )
    expect(means.length).toBeGreaterThan(1)
    expect(new Set(means).size).toBeGreaterThan(1)
    expect([...table.column('mean')]).toEqual(means)
  })

  it('lists a file once when it needs a choice or has no such axis', async () => {
    const stack = { name: 'stack.tif', input: await fixture('stack.tif') }
    const mean = { version: 1, steps: [{ statistics: {} }] } as const
    const { failed } = await runMany([stack], mean, { each: 'z' })
    expect(failed).toMatchObject([
      { file: 'stack.tif', code: 'CHOOSE_PLANE', suggested: { steps: mean.steps } },
    ])
    const other = await runMany([stack], mean, { each: 'depth' })
    expect(other.failed).toMatchObject([{ message: expect.stringContaining('It has z, channel') }])
  })

  it('keeps the most common unit and breaks ties by file order', async () => {
    const micrometres = await fixture('stack.tif')
    const text = Buffer.from(micrometres).toString('latin1').replaceAll('\u00c2\u00b5m"', 'dam"')
    const decametres = Buffer.from(text, 'latin1')
    const one = { version: 1, open: { at: { z: 0, channel: 0 } }, steps } as const
    const files = [decametres, micrometres, micrometres]
    const { failed, results, columns } = await runMany(files, one)
    expect(columns.find(({ name }) => name === 'physicalArea')?.unit).toBe('\u00b5m\u00b2')
    expect(results.map(({ file }) => file)).toEqual(['image 2', 'image 3'])
    expect(failed).toMatchObject([{ file: 'image 1', code: 'OTHER_UNIT' }])
    expect(failed[0]?.message).toMatch(
      /^The column "physicalArea" is in dam² here, and in µm² in the table/u,
    )

    const reversed = await runMany(files.toReversed(), one)
    expect(reversed.columns.find(({ name }) => name === 'physicalArea')).toEqual(
      columns.find(({ name }) => name === 'physicalArea'),
    )
    expect(reversed.failed).toMatchObject([{ file: 'image 3', code: 'OTHER_UNIT' }])

    const tie = await runMany([decametres, micrometres, micrometres, decametres], one)
    expect(tie.columns.find(({ name }) => name === 'physicalArea')?.unit).toBe('dam²')
    expect(tie.results.map(({ file }) => file)).toEqual(['image 1', 'image 4'])
    expect(tie.failed.map(({ file }) => file)).toEqual(['image 2', 'image 3'])
  })

  it('counts results without a unit alongside scaled values', async () => {
    const packed = 'tests/fixtures/values/packed.nc'
    const classic = 'tests/fixtures/values/classic.nc'
    const mean = { version: 1, steps: [{ statistics: {} }] } as const
    const kelvin = await runMany([squares(0), packed, classic], mean)
    expect(kelvin.failed).toMatchObject([{ file: 'image 1', code: 'OTHER_UNIT' }])
    expect(kelvin.columns.find(({ name }) => name === 'mean')?.unit).toBe('K')
    expect(kelvin.rows().map(({ min, invalidCount }) => [min, invalidCount])).toEqual([
      [287, 3],
      [287, 3],
    ])

    const counts = await runMany([packed, squares(0), squares(1)], mean)
    expect(counts.failed).toMatchObject([{ file: packed, code: 'OTHER_UNIT' }])
    expect(counts.columns.find(({ name }) => name === 'mean')?.unit).toBeUndefined()
    expect(counts.rowCount).toBe(2)
  })

  it('stops for a wrong program and for an abort', async () => {
    const none = { version: 1, steps: [{ gray: {} }] } as const
    await expect(runMany([squares(0)], none)).rejects.toThrow('needs a step that measures')
    const wrong = { version: 1, steps: [{ objects: { size: 3 } }] } as const
    await expect(runMany([squares(0)], wrong)).rejects.toThrow('size')
    await expect(runMany([], program)).rejects.toThrow('Pass at least one file')
    const signal = AbortSignal.abort()
    await expect(runMany([squares(0)], program, { signal })).rejects.toThrow('abort')
  })
})
