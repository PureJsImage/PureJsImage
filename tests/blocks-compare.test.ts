import { describe, expect, it, vi } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { openImage, run } from '../src/blocks/index.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { files, fixture, pixels, png, table } from './helpers/second-image.ts'
import { tiledGeoTiff } from './helpers/stac-cog.ts'

// `program-checks.test.ts` compares the numbers of these blocks with other software.

type Picture = Awaited<ReturnType<typeof pixels>>

/** The color of one pixel of a picture, in words. */
function colorAt({ data, width }: Picture, x: number, y: number) {
  const [r = 0, g = 0, b = 0] = [0, 1, 2].map((c) => Number(data[(y * width + x) * 3 + c]))
  if (r === g && g === b) return 'gray'
  if (r > g + 20 && g > b + 60) return 'yellow'
  return r > b ? 'red' : 'blue'
}

const stored = (samples: readonly number[], width: number, format: 'gray8' | 'rgb8' | 'rgba8') => {
  const height = 1
  const raw = { width, height, format }
  return createImageLibrary([pngCodec]).fromRaw(Uint8Array.from(samples), raw).png().toBuffer({})
}
const withFile = (more = {}) => ({ compare: { with: { open: { file: 'b', ...more } } } })

describe('compare', () => {
  it('says that only one of the images can have transparent pixels', async () => {
    const clear = await stored([9, 9, 9, 255, 9, 9, 9, 0], 2, 'rgba8')
    const solid = await stored([9, 9, 9, 9, 9, 9], 2, 'rgb8')
    const compared = (data: Uint8Array, b: Uint8Array) =>
      table({ data, inputs: files({ b }), steps: [withFile()] })
    const { rows, notes } = await compared(clear, solid)
    expect(rows[0]).toMatchObject({ different: 0.5 })
    expect(notes.join(' ')).toContain('Only this image can have transparent pixels.')
    const other = (await compared(solid, clear)).notes.join(' ')
    expect(other).toContain('Only the image "with" can have transparent pixels.')
    expect((await compared(clear, clear)).notes.join(' ')).not.toContain('transparency')
  })

  it('counts a pixel that only one image has, without a number for it', async () => {
    const data = await fixture('holes.tif')
    const high = { mask: { with: { steps: [{ threshold: { above: 450.03 } }] } } }
    const present = async (steps: readonly unknown[]) =>
      (await table({ data, steps: [...steps, { statistics: {} }] })).rows[0]?.finiteCount ?? 0
    const share = 1 - (await present([high])) / (await present([]))
    const { rows } = await table({ data, steps: [high, { compare: { with: 'source' } }] })
    expect(rows[0]).toMatchObject({ mean: 0, largest: 0 })
    expect(rows[0]?.different).toBeCloseTo(share, 12)
    const { rows: same } = await table({ data, steps: [{ compare: { with: 'source' } }] })
    expect(same).toMatchObject([{ different: 0, mean: 0, largest: 0, similarity: 1 }])
  })

  it('shows the other image, this one and the difference', async () => {
    const data = await fixture('page-after.png')
    const inputs = files({ b: await fixture('page-before.png') })
    const large = await pixels({ data, inputs, steps: [withFile()] })
    // Three images of 96 x 72 with 8 white pixels between them.
    expect([large.width, large.height, large.sampleType]).toEqual([304, 72, 'uint8'])
    // The pixel at 12, 10 in both images, and in the one that changed the samples are inverted.
    const [before, after] = [12, 104 + 12].map((x) => {
      const from = (10 * large.width + x) * 3
      return [...large.data.slice(from, from + 3)].map(Number)
    })
    const own = await pixels({ data, steps: [{ region: { x: 12, y: 10, width: 1, height: 1 } }] })
    expect(after).toEqual([...own.data])
    expect(before).toEqual(after?.map((sample) => 255 - sample))
    const at = [
      [12, 10],
      [90, 5],
      [5, 60],
    ] as const
    expect(at.map(([x, y]) => colorAt(large, 208 + x, y))).toEqual(['red', 'red', 'gray'])
    // One changed pixel stays visible in a smaller picture. Here the images are below each other.
    const { compare } = withFile()
    const small = await pixels({ data, inputs, steps: [{ compare: { ...compare, size: 100 } }] })
    expect([small.width, small.height]).toEqual([32, 88])
    expect(colorAt(small, 30, 64 + 1)).toBe('red')
    expect(small.notes.join()).toContain('at 1/3 of their size. The numbers count every pixel.')
  })

  it('shows lower values in blue, higher ones in red and lost pixels in yellow', async () => {
    const data = await fixture('holes.tif')
    const open = { region: { x: 0, y: 0, width: 80, height: 60 } }
    const steps = [{ blur: { sigma: 3 } }, { compare: { with: 'source' } }]
    const picture = await pixels({ data, open, steps })
    const image = await pixels({ data, open, steps: [{ calculate: { formula: 'image' } }] })
    const smooth = await pixels({ data, open, steps: [{ blur: { sigma: 3 } }] })
    const seen = new Set<string>()
    const wrong = [...image.data.keys()].filter((i) => {
      const apart = Number(smooth.data[i]) - Number(image.data[i])
      const color = colorAt(
        picture,
        2 * (image.width + 8) + (i % image.width),
        Math.floor(i / image.width),
      )
      if (Math.abs(apart) > 1) seen.add(color)
      return apart > 1 ? color !== 'red' : apart < -1 ? color !== 'blue' : false
    })
    expect(wrong).toEqual([])
    expect(seen).toEqual(new Set(['red', 'blue']))
    const high = { mask: { with: { steps: [{ threshold: { above: 450.03 } }] } } }
    const cut = await pixels({ data, open, steps: [high, { compare: { with: 'source' } }] })
    const low = [...image.data].findIndex((value) => Number(value) < 450)
    expect(colorAt(cut, 2 * 88 + (low % 80), Math.floor(low / 80))).toBe('yellow')
  })

  it('draws a map that starts in the south with its northern row on top', async () => {
    /** Rows of 48 equal samples. The first row is the southern one. */
    const map = (rows: readonly number[]) =>
      tiledGeoTiff({
        ...{ width: 48, height: rows.length, tile: 16, bits: 8, epsg: 32610 },
        transform: [10, 0, 500000, 0, 10, 4000000],
        sample: (_, y) => rows[y] ?? 0,
      })
    const inputs = files({ b: map([10, 20, 30]) })
    const steps = [{ compare: { with: { open: { file: 'b' } }, size: 64 } }]
    const data = await png({ data: map([10, 20, 90]), inputs, steps })
    const picture = await pixels({ data, steps: [] })
    // The images are below each other, because three beside each other would be smaller.
    expect([picture.width, picture.height]).toEqual([48, 25])
    const red = [0, 1, 2, 11, 12, 13].map((y) => Number(picture.data[y * 48 * 3]))
    expect(red.slice(0, 3)).toEqual([...red.slice(0, 3)].sort((a, b) => b - a))
    expect(red.slice(4)).toEqual(red.slice(1, 3))
    expect(red[3]).toBeGreaterThan(red[0] ?? 0)
    expect([22, 23, 24].map((y) => colorAt(picture, 0, y))).toEqual(['red', 'gray', 'gray'])
  })

  it('compares transparency, and one gray value with every color', async () => {
    const opaque = await stored([10, 20, 30, 40, 50, 60], 2, 'rgb8')
    const half = await stored([10, 20, 30, 255, 40, 50, 60, 100], 2, 'rgba8')
    const run = async (data: Uint8Array, b: Uint8Array) =>
      (await table({ data, inputs: files({ b }), steps: [withFile()] })).rows
    const wanted = [
      { different: 0.5, mean: 155 / 8, largest: 155 },
      { x: 1, y: 0, width: 1, height: 1, different: 1, mean: 155 / 4, largest: 155 },
    ]
    expect(await run(half, opaque)).toMatchObject(wanted)
    expect(await run(opaque, half)).toMatchObject(wanted)
    const gray = await stored([20, 50], 2, 'gray8')
    expect(await run(opaque, gray)).toMatchObject([{ different: 1, mean: 40 / 6, largest: 10 }, {}])
  })

  it('refuses numbered objects against other images', async () => {
    const data = await fixture('cells.tif')
    const inputs = files({ b: data })
    const labels = { kind: 'labels' } as const
    await expect(
      pixels({ data, open: labels, inputs, steps: [withFile({ kind: 'values' })] }),
    ).rejects.toThrow('One image holds numbered objects and the other one measured values.')
    const { rows, columns } = await table({ data, open: labels, inputs, steps: [withFile(labels)] })
    expect(columns.map(({ name }) => name).slice(4)).toEqual([
      'objects',
      'matched',
      'missed',
      'extra',
      'f1',
    ])
    expect(rows).toMatchObject([{ objects: 5, matched: 5, missed: 0, extra: 0, f1: 1 }])
  })

  it('says in the report what it found', async () => {
    const image = async (name: string, open = {}) =>
      openImage(new File([await fixture(name)], name), open)
    const before = await image('page-before.png')
    const pages = (await image('page-after.png')).compare({ with: before })
    const { report } = await pages.table()
    expect(report).toContain(
      '1 compare input "with": 10.4% of the pixels differ, mean 13.8, largest 241, similarity 0.786653',
    )
    const drawn = await image('cells.tif', { kind: 'labels' })
    const large = drawn.objects().keep({ area: { min: 120 } })
    const objects = (await image('cells.tif')).threshold({ above: 0 }).objects()
    const { report: matches } = await objects.compare({ with: large }).table()
    expect(matches).toContain(
      '3 compare input "with" (kind labels) after objects, keep: matched 4, missed 0, extra 1, F1 0.888889',
    )
  })

  it('shows the whole images next to a picture of another size in look()', async () => {
    const data = await fixture('page-after.png')
    const steps = [{ gray: {} }, { compare: { with: 'source', size: 64 } }]
    const chain = run(new File([data], 'page.png'), { version: 1, steps })
    const { panels, bytes } = await chain.look({ panelSize: 96 })
    expect(panels.map(({ area }) => [area.width, area.height])).toEqual([
      [96, 72],
      [96, 72],
      [20, 61],
    ])
    // The panel shows the same as a panel without a comparison after it.
    const alone = await run(new File([data], 'page.png'), {
      version: 1,
      steps: steps.slice(0, 1),
    }).look({ panelSize: 96 })
    const part = async (png: Uint8Array, area: (typeof panels)[number]['area'] | undefined) =>
      (await pixels({ data: png, steps: [{ region: { ...area } }] })).data
    expect(await part(bytes, panels[1]?.area)).toEqual(
      await part(alone.bytes, alone.panels[1]?.area),
    )
  })
})

describe('expect', () => {
  const cells = { threshold: { above: 0 } }
  const run = async (check: unknown, steps: readonly unknown[] = [cells, { objects: {} }]) =>
    pixels({ data: await fixture('cells.tif'), steps: [...steps, { expect: check }] })

  it('runs for every kind of result, and changes nothing', async () => {
    const wrong = { rows: { min: 40, max: 80 } }
    await expect(run(wrong)).rejects.toMatchObject({
      step: 3,
      block: 'expect',
      code: 'EXPECT_FAILED',
      // The report says what was measured.
      message: [
        'Step 3 (expect) failed. The table has 5 rows, expected 40 to 80.',
        'Input 64 x 48 uint8 image. Read at full size.',
        '1 threshold above 0: 26.1% marked',
        '2 objects: 5 found. Median 145 px. The largest holds 31.1% of the marked area.',
        '3 expect rows 40 to 80.',
      ].join('\n'),
    })
    const made = await run({ rows: { min: 5, max: 5 }, marked: { max: 60 } })
    const plain = await pixels({
      data: await fixture('cells.tif'),
      steps: [cells, { objects: {} }],
    })
    expect([made.data, made.sampleType]).toEqual([plain.data, plain.sampleType])
  })

  it('counts marked pixels in percent, before and after objects are numbered', async () => {
    const { data } = await pixels({ data: await fixture('cells.tif'), steps: [cells] })
    const marked = [...data].filter(Number).length
    const percent = Number(((100 * marked) / data.length).toPrecision(4))
    const text = `${percent}% of the pixels are marked, expected at least 90%.`
    await expect(run({ marked: { min: 90 } }, [cells])).rejects.toThrow(text)
    await expect(run({ marked: { min: 90 } })).rejects.toThrow(text)
  })

  it('counts missing pixels as not marked', async () => {
    const data = await fixture('holes.tif')
    // Every sample that is present is above 0. The numbers of a labels file can miss some too.
    const open = { kind: 'labels' } as const
    const source = await pixels({ data, steps: [] })
    const { missing = [] } = source.components[0] ?? {}
    const holds = (value: number | bigint) =>
      !missing.includes(value) && Number.isFinite(Number(value))
    const present = [...source.data].filter(holds)
    const percent = Number(((100 * present.length) / source.data.length).toPrecision(4))
    const check = { expect: { marked: { max: 0 } } }
    const text = `${percent}% of the pixels are marked, expected at most 0%.`
    expect(percent).toBeLessThan(99)
    await expect(pixels({ data, open, steps: [check] })).rejects.toThrow(text)
    const steps = [{ threshold: { above: 0 } }, check]
    await expect(pixels({ data, steps })).rejects.toThrow(text)
  })

  it('runs inside the program of a second image', async () => {
    const check = { expect: { marked: { min: 99 } } }
    await expect(
      run({ rows: { min: 1 } }, [
        cells,
        { mask: { with: { steps: [cells, check] } } },
        { objects: {} },
      ]),
    ).rejects.toThrow('Step 2 (mask) failed. In "with": Step 2 (expect) failed.')
  })

  it('says what it needs', async () => {
    await expect(run({ rows: { min: 1 } }, [cells])).rejects.toThrow('"rows" counts a table.')
    await expect(run({ marked: { min: 1 } }, [])).rejects.toThrow('"marked" needs a mask')
    await expect(run({})).rejects.toThrow('Set "rows" or "marked", or both.')
    expect(() => checkProgram([{ expect: { rows: { least: 1 } } }])).toThrow(
      'Set it to { "min": 40, "max": 80 } or to one of the two.',
    )
  })

  it('aborts a sink instead of closing it, for pictures and for files that keep values', async () => {
    const data = await fixture('cells.tif')
    for (const format of ['png', 'tiff'] as const)
      for (const max of [1, 90]) {
        const seen: string[] = []
        const note = (what: string) => async () => void seen.push(what)
        const abort = vi.fn(note('abort'))
        const sink = { write: note('write'), patch: note('patch'), close: note('close'), abort }
        const written = openImage(data)
          .threshold({ above: 0 })
          .expect({ marked: { max } })
          .file({ format, sink })
        const passes = max === 90
        if (passes) await written
        else await expect(written).rejects.toMatchObject({ code: 'EXPECT_FAILED' })
        expect(seen[0]).toBe('write')
        expect(seen.filter((what) => what === 'close' || what === 'abort')).toEqual([
          passes ? 'close' : 'abort',
        ])
        expect(seen.at(-1)).toBe(passes ? 'close' : 'abort')
        if (!passes)
          expect(abort).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXPECT_FAILED' }))
      }
  })

  it('writes each of two sinks that are asked for together', async () => {
    const image = openImage(await fixture('cells.tif')).threshold({ above: 0 })
    const sinks = [new Uint8ArraySink(), new Uint8ArraySink()]
    await Promise.all(sinks.map((sink) => image.file({ sink })))
    const { bytes } = await image.file()
    for (const sink of sinks) expect(sink.toUint8Array()).toEqual(bytes)
  })

  it('aborts a sink that cannot close', async () => {
    const abort = vi.fn(async () => {})
    const close = async () => {
      throw Error('The disk is full')
    }
    const file = openImage(await fixture('cells.tif')).file({
      sink: { write: async () => {}, close, abort },
    })
    await expect(file).rejects.toThrow('The disk is full')
    expect(abort).toHaveBeenCalledTimes(1)
  })
})

it('marks a change in opacity in the difference panel', async () => {
  const rgb = await stored([10, 20, 30, 40, 50, 60], 2, 'rgb8')
  const rgba = await stored([10, 20, 30, 255, 40, 50, 60, 20], 2, 'rgba8')
  for (const [data, b] of [
    [rgb, rgba],
    [rgba, rgb],
  ] as const) {
    const picture = await pixels({ data, inputs: files({ b }), steps: [withFile()] })
    expect(colorAt(picture, 20, 0)).toBe('gray')
    expect(colorAt(picture, 21, 0)).toBe('red')
  }
})
