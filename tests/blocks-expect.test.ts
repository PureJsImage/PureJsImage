import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { openImage } from '../src/blocks/index.ts'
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

  it('fails after a sink has received its file, as the description says', async () => {
    const seen: string[] = []
    const note = (what: string) => async () => void seen.push(what)
    const sink = { write: note('write'), close: note('close'), abort: note('abort') }
    const file = new File([await fixture('cells.tif')], 'cells.tif')
    const checked = openImage(file)
      .threshold({ above: 0 })
      .expect({ marked: { max: 1 } })
    await expect(checked.file({ sink })).rejects.toMatchObject({ code: 'EXPECT_FAILED' })
    expect([...new Set(seen)]).toEqual(['write', 'close'])
  })
})
