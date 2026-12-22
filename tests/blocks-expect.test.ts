import { describe, expect, it, vi } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { openImage } from '../src/blocks/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { fixture, pixels } from './helpers/second-image.ts'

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
