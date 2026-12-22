import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { checkProgram } from '../src/blocks/check.ts'
import { type Answer, runTogether, type SessionOptions, type Want } from '../src/blocks/session.ts'
import type { SourceOptions } from '../src/blocks/source.ts'
import { Table } from '../src/blocks/table.ts'
import { nodeFormats } from '../src/inspect/node-formats.ts'
import { localInput } from '../src/inspect/node-input.ts'
import type { ImageInput } from '../src/node-source.ts'
import { swapSampleBytes } from '../src/sample-bytes.ts'
import { smallTiff } from './helpers/small-tiff.ts'

type Program = readonly [steps: readonly unknown[], want: Exclude<Want['kind'], 'model'> | Want]

async function job(
  data: ImageInput,
  select: SourceOptions,
  programs: readonly Program[],
  options: SessionOptions = {},
) {
  const { answers, cost } = await runTogether(
    { select, resolve: (given) => localInput(data, given), platform: async () => nodeFormats },
    programs.map(([steps, want]) => ({
      steps: checkProgram(steps),
      want: typeof want === 'object' ? want : want === 'file' ? { kind: want } : { kind: want },
    })),
    options,
  )
  const made = answers.map((answer): Answer => {
    if (answer.status === 'rejected') throw answer.reason
    return answer.value
  })
  const [run] = cost.runs
  if (!run) throw Error('Nothing ran')
  return { made, cost, run }
}
async function one(
  data: ImageInput,
  steps: readonly unknown[],
  want: Program[1],
  select: SourceOptions = {},
  options: SessionOptions = {},
) {
  const { made } = await job(data, select, [[steps, want]], options)
  const [answer] = made
  if (!answer) throw Error('There is no answer')
  return answer
}
type Input = readonly [
  data: ImageInput,
  steps: readonly unknown[],
  select?: SourceOptions,
  options?: SessionOptions,
]
async function pixels(...[data, steps, select, options]: Input) {
  const { value, notes } = await one(data, steps, 'pixels', select, options)
  if (!('sampleType' in value)) throw Error('There are no pixels')
  return { ...value, notes }
}
async function table(...[data, steps, select, options]: Input) {
  const answer = await one(data, steps, 'table', select, options)
  if (!(answer.value instanceof Table)) throw Error('There is no table')
  return { ...answer, rows: answer.value.rows() }
}

/** Fast to compare. */
function bytesOf(answer: PromiseSettledResult<Answer> | undefined) {
  if (answer?.status !== 'fulfilled') throw answer?.reason
  const { value } = answer.value
  if (value instanceof Table) return JSON.stringify(value)
  const data = 'data' in value ? value.data : 'bytes' in value ? value.bytes : undefined
  if (!data) throw Error('There are no bytes')
  const { buffer, byteOffset, byteLength } = data
  return Buffer.from(buffer, byteOffset, byteLength).toString('latin1')
}

type Numbers = Float64Array | Float32Array | Uint8Array | Uint16Array | BigInt64Array
const codes = new Map<string, string>([
  ['Float64Array', '<f8'],
  ['Float32Array', '<f4'],
  ['Uint8Array', '|u1'],
  ['Uint16Array', '<u2'],
  ['BigInt64Array', '<i8'],
])
/** An NPY file names no axes. */
const plane = { axes: ['axis1', 'axis0'] } as const
/** An NPY file with rows of `width` numbers. */
function npy(width: number, values: Numbers) {
  const shape = `(${values.length / width}, ${width})`
  const type = codes.get(values.constructor.name)
  const text = `{'descr': '${type}', 'fortran_order': False, 'shape': ${shape}, }`
  const head = Buffer.from(`\x93NUMPY\x01\x00\x00\x00${text.padEnd(117)}\n`, 'latin1')
  head.writeUInt16LE(118, 8)
  return new Uint8Array(Buffer.concat([head, new Uint8Array(values.buffer)]))
}

// The same picture as in the Python script that made the numbers below.
const wide = 40
const high = 30
const sample = (x: number, y: number) => ((x * 7 + y * 13) % 17) + Math.floor((x * y) / 10)
const picture = Float64Array.from({ length: wide * high }, (_, i) =>
  sample(i % wide, Math.floor(i / wide)),
)
const file = npy(wide, picture)
const pyramid = join(import.meta.dirname, 'fixtures/cog/showcase-subifd-deflate-rotated.tif')

describe('blocks on the engine', () => {
  it('smooths like scikit-image and keeps missing samples missing', async () => {
    // skimage.filters.gaussian(image, 1.3, preserve_range=True), scikit-image 0.25
    const expected = [5.42126666565133, 7.65432802280181, 7.013420040667491, 36.06043743400693]
    const at = [0, 39, 29 * wide, 14 * wide + 20]
    for (const size of [16, 256]) {
      const { data, sampleType } = await pixels(file, [{ blur: { sigma: 1.3 } }], plane, { size })
      expect(sampleType).toBe('float64')
      expected.forEach((value, i) => {
        expect(Number(data[at[i] ?? 0])).toBeCloseTo(value, 11)
      })
    }
    // The same filter over the samples, divided by the filter over ones where they are present.
    const holes = picture.map((value, i) =>
      (i % wide) % 11 === 3 && Math.floor(i / wide) % 7 === 2 ? Number.NaN : value,
    )
    const { data } = await pixels(npy(wide, holes), [{ blur: { sigma: 1.3 } }], plane, { size: 16 })
    expect(Array.from(data, Number).filter(Number.isNaN)).toHaveLength(16)
    expect(data[2 * wide + 3]).toBeNaN()
    for (const [i, value] of [
      [0, 5.40598910037566],
      [2 * wide + 4, 8.001894267408584],
      [3 * wide + 3, 8.514186997381987],
    ] as const)
      expect(Number(data[i])).toBeCloseTo(value, 11)
  })

  it('counts windows in full-resolution pixels at every level', async () => {
    const area = { x: 512, y: 256, width: 256, height: 128 }
    const small = { dataset: 0, level: 1, region: area }
    const level = await pixels(pyramid, [], small)
    expect([level.width, level.height]).toEqual([128, 64])
    const steps = [{ blur: { sigma: 3, component: 1 } }]
    const smooth = await pixels(pyramid, steps, small)
    // The file says that 255 means nothing was measured.
    expect(level.components[1]).toEqual({ id: 'green', missing: [255] })
    const green = Float64Array.from({ length: 128 * 64 }, (_, i) => {
      const value = Number(level.data[3 * i + 1])
      return value === 255 ? Number.NaN : value
    })
    // Sigma 3 is 1.5 pixels of this level. The region is cut first, so its edge repeats.
    const plain = await pixels(npy(128, green), [{ blur: { sigma: 1.5 } }], plane)
    for (let i = 0; i < green.length; i += 97)
      expect(Number(smooth.data[i])).toBeCloseTo(Number(plain.data[i]), 4)
    const skipped = await pixels(pyramid, [{ blur: { sigma: 0.9, component: 1 } }], small)
    expect(Array.from(skipped.data, Number)).toEqual([...green])
    expect(skipped.notes.join(' ')).toMatch(/blur\) was skipped\. Its sigma of 0\.9 is less/u)
  })

  it('decodes only the tiles under a region of a TIFF picture', async () => {
    const region = { x: 1700, y: 800, width: 90, height: 70 }
    const { made, cost, run } = await job(pyramid, { region }, [[[], 'pixels']])
    expect(cost.decoded).toEqual({ tiles: run.plan.work.stored.source?.tiles, starts: 0 })
    expect(cost.decoded?.tiles).toBeLessThanOrEqual(4)
    const stored = await pixels(pyramid, [], { dataset: 0, region })
    expect(made[0]?.value).toMatchObject({ width: 90, height: 70, data: stored.data })
  })

  it('counts the rest of a compressed strip in a mirrored TIFF', async () => {
    const strip = { width: 40, height: 300, bytesPerSample: 1, deflate: true } as const
    const mirrored = smallTiff({ ...strip, orientation: 2 })
    const region = { x: 3, y: 2, width: 9, height: 5 }
    const { cost, run } = await job(mirrored, { level: 0, region }, [[[], 'pixels']])
    expect(cost.decoded).toEqual({ tiles: 300, starts: 1 })
    expect(run.plan.work.stored.source).toEqual(cost.decoded)
  })

  it('keeps every digit of large whole numbers, or says that it cannot', async () => {
    const large = 2n ** 53n
    const values = BigInt64Array.of(large, large + 1n, large + 2n, -large - 1n)
    const data = npy(2, values)
    const kept = await pixels(data, [{ region: { x: 1, y: 0, width: 1, height: 2 } }], plane)
    expect(kept.data).toEqual(BigInt64Array.of(large + 1n, -large - 1n))
    // In float64 the second number equals the level.
    const marked = await pixels(data, [{ threshold: { above: 2 ** 53 } }], plane)
    expect([...marked.data]).toEqual([0, 1, 1, 0])
    expect(marked.notes).toEqual([])
    const { notes } = await pixels(data, [{ blur: { sigma: 1 } }], plane)
    expect(notes.join(' ')).toMatch(/calculates in float64.*lose their last digits/u)
  })

  it('finds an Otsu level and saves it as a number that gives the same mask', async () => {
    const bytes = npy(wide, Uint8Array.from(picture))
    // skimage.filters.threshold_otsu gives 45. 360 pixels are above it and 840 are not.
    for (const [side, level, marked] of [
      ['above', 45, 360],
      ['below', 46, 840],
    ] as const) {
      const found = await table(
        bytes,
        [{ threshold: { [side]: 'otsu' } }, { statistics: {} }],
        plane,
      )
      expect(found.steps[0]).toEqual({ threshold: { [side]: level } })
      expect(Number(found.rows[0]?.mean) * wide * high).toBeCloseTo(marked, 8)
      expect((await table(bytes, found.steps, plane)).rows).toEqual(found.rows)
    }
  })

  it('measures objects like scikit-image', async () => {
    // skimage.measure.regionprops(skimage.measure.label(image > 70, connectivity=...))
    const steps = (connectivity: number) => [
      { threshold: { above: 70 } },
      { objects: { connectivity } },
    ]
    expect((await table(file, steps(4), plane)).rows).toHaveLength(5)
    for (const size of [16, 256]) {
      const { rows } = await table(file, steps(8), plane, { size })
      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({ label: 1, x: 22, y: 16, width: 18, height: 14, area: 150 })
      // This library counts from the corner of a pixel and scikit-image from its centre.
      expect(rows[0]?.centroidX).toBeCloseTo(32.7 + 0.5, 12)
      expect(rows[0]?.centroidY).toBeCloseTo(24.366666666666667 + 0.5, 12)
      expect(rows[0]?.majorAxisLength).toBeCloseTo(19.04881433010937, 11)
      expect(rows[0]?.minorAxisLength).toBeCloseTo(11.877354987788008, 11)
    }
  })

  it('keeps numbered objects apart where they touch', async () => {
    const labels = Uint16Array.of(3, 3, 7, 7, 0, 3, 3, 7, 7, 0, 0, 0, 0, 0, 3)
    const data = npy(5, labels)
    const { rows } = await table(data, [{ objects: {} }], { ...plane, kind: 'labels' })
    expect(rows.map(({ label, area }) => [label, area])).toEqual([
      [3, 5],
      [7, 4],
    ])
    const joined = await table(data, [{ threshold: { above: 0 } }, { objects: {} }], plane)
    expect(joined.rows.map(({ area }) => area)).toEqual([9])
    const drawn = await pixels(data, [{ objects: {} }], { ...plane, kind: 'labels' })
    expect([...drawn.data]).toEqual([...labels])
    await expect(table(data, [{ objects: {} }], plane)).rejects.toThrow(
      /objects.*Use threshold first/u,
    )
  })

  it('draws the edges of a mask and between touching objects', async () => {
    const values = new Uint8Array(12 * 9)
    for (let y = 1; y < 8; y++)
      values.fill(1, y * 12 + 1, y * 12 + 6).fill(2, y * 12 + 6, y * 12 + 11)
    const data = npy(12, values)
    const edges = async (steps: readonly unknown[], kind?: 'labels') => {
      const { data: colors } = await pixels(
        data,
        steps,
        { ...plane, ...(kind ? { kind } : {}) },
        { size: 4 },
      )
      const row = 4 * 12
      return Array.from({ length: 12 }, (_, x) =>
        colors[3 * (row + x) + 1] === 255 && !colors[3 * (row + x)] ? '#' : '.',
      ).join('')
    }
    const mask = [{ threshold: { above: 0 } }, { objects: {} }]
    expect(await edges([...mask, { outline: {} }])).toBe('.#........#.')
    expect(await edges([...mask, { outline: { width: 2 } }])).toBe('.##......##.')
    expect(await edges([{ outline: {} }], 'labels')).toBe('.#...##...#.')
  })

  it('gives equal results together, alone, at any tile size and at any limit', async () => {
    const size = [120, 90] as const
    const colors = new Uint8Array(size[0] * size[1] * 3)
    for (let i = 0; i < colors.length; i++) {
      const [x, y] = [Math.floor(i / 3) % size[0], Math.floor(i / 3 / size[0])]
      colors[i] = 120 + 70 * Math.sin(x / 9 + (i % 3)) * Math.cos(y / 11) + ((i * 7919) % 23)
    }
    const photo = sharp(colors, { raw: { width: size[0], height: size[1], channels: 3 } })
    const deep = { width: size[0], height: size[1], bytesPerSample: 2, gap: 5 } as const
    const files: readonly (readonly [string, Uint8Array, SourceOptions, number])[] = [
      ['jpeg', await photo.clone().jpeg({ quality: 90 }).toBuffer(), {}, 110],
      ['turned', await photo.clone().withMetadata({ orientation: 6 }).jpeg().toBuffer(), {}, 110],
      ['strips', smallTiff({ ...deep, rowsPerStrip: 7 }), { dataset: 0 }, 8000],
      ['tiles', smallTiff({ ...deep, tile: [32, 48] }), { dataset: 0 }, 8000],
    ]
    for (const [name, data, select, below] of files) {
      const steps = [{ blur: { sigma: 1.5 } }, { threshold: { below } }, { objects: {} }]
      const programs: readonly Program[] = [
        [steps, 'table'],
        [[...steps, { outline: {} }], { kind: 'file', format: 'webp' }],
        [steps.slice(0, 1), 'pixels'],
      ]
      const all = await job(data, select, programs)
      const results = all.made.map(({ value }) => (value instanceof Table ? value.rows() : value))
      const same = (made: readonly Answer[], expected: readonly unknown[], what: string) =>
        expect(
          made.map(({ value }) => (value instanceof Table ? value.rows() : value)),
          `${name}: ${what}`,
        ).toEqual(expected)
      expect(all.cost.runs).toHaveLength(1)
      expect(all.run.work).toEqual(all.run.plan.work)
      if (all.cost.decoded) {
        const { tiles, starts } = all.cost.decoded
        expect({ tiles, starts }, name).toEqual(all.run.plan.work.stored.source)
        expect(starts, name).toBeLessThanOrEqual(1)
      }
      const alone = await job(data, select, programs.slice(1, 2))
      same(alone.made, results.slice(1, 2), 'alone')
      const limits = { maxWorkingBytes: Math.ceil(all.run.peakBytes * 1.55) }
      const tight = await job(data, { ...select, limits }, programs, { size: 24 })
      same(tight.made, results, 'small tiles and little memory')
      for (const { work, plan } of tight.cost.runs) expect(work, name).toEqual(plan.work)
    }
  })

  it('reads a tiled 16-bit file once for a table and a picture with outlines', async () => {
    const options = { width: 320, height: 256, bytesPerSample: 2, tile: [64, 64] } as const
    const data = smallTiff(options)
    // The graph engine reads these tiles again for every step and passes this limit.
    const limits = { maxWorkingBytes: 8 * 2 ** 20, maxExecutionBytes: Math.ceil(1.2 * data.length) }
    const steps = [{ blur: { sigma: 1.5 } }, { threshold: { below: 8000 } }, { objects: {} }]
    const { made, cost } = await job(data, { dataset: 0, limits }, [
      [steps, 'table'],
      [[...steps, { outline: {} }], { kind: 'file', format: 'png' }],
    ])
    expect(made).toHaveLength(2)
    expect(cost.bytesRead).toBeLessThanOrEqual(1.2 * data.length)
  })

  it('refuses before it reads a pixel, and does not disturb other programs', async () => {
    const data = npy(1000, new Float32Array(1000 * 400))
    const steps = [{ blur: { sigma: 20 } }]
    const limits = { maxWorkingBytes: 2 ** 20 }
    const { answers, cost } = await runTogether(
      {
        select: { ...plane, limits },
        resolve: (given) => localInput(data, given),
        platform: async () => nodeFormats,
      },
      [{ steps: checkProgram(steps), want: { kind: 'file' } }],
    )
    expect(answers[0]).toMatchObject({ reason: { code: 'LIMIT_EXCEEDED' } })
    expect(cost).toMatchObject({ runs: [], bytesRead: 0 })
    const good = [{ region: { x: 0, y: 0, width: 4, height: 4 } }]
    const mixed = await runTogether(
      {
        select: plane,
        resolve: (given) => localInput(data, given),
        platform: async () => nodeFormats,
      },
      [
        { steps: checkProgram([{ outline: {} }]), want: { kind: 'file' } },
        { steps: checkProgram(good), want: { kind: 'table' } },
        { steps: checkProgram(good), want: { kind: 'pixels' } },
        { steps: checkProgram(good), want: { kind: 'pixels' }, signal: AbortSignal.abort() },
      ],
    )
    expect(mixed.answers.map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
      'fulfilled',
      'rejected',
    ])
    expect(mixed.answers[0]).toMatchObject({
      reason: { message: expect.stringMatching(/Step 1 \(outline\) failed.*Use threshold/u) },
    })
    expect(mixed.answers[1]).toMatchObject({
      reason: { message: expect.stringContaining('Add objects or statistics') },
    })
  })

  it('answers in groups what does not fit together, and refuses only what never fits', async () => {
    const data = npy(
      350,
      Float32Array.from({ length: 350 * 250 }, (_, i) => (i * 7919) % 251),
    )
    const programs: readonly Program[] = [
      [[], 'pixels'],
      [[{ statistics: {} }], 'table'],
      [[{ blur: { sigma: 1 } }], 'pixels'],
      [[{ region: { x: 1, y: 0, width: 349, height: 250 } }], 'pixels'],
    ]
    const free = await job(data, plane, programs)
    expect(free.cost.runs.map(({ requests }) => requests)).toEqual([[0, 1, 2, 3]])
    // The blurred pixels are float64, and alone they need more than this.
    const limits = { maxWorkingBytes: 1_050_000 }
    const seen: number[] = []
    const { answers, cost } = await runTogether(
      {
        select: { ...plane, limits },
        resolve: (given) => localInput(data, given),
        platform: async () => nodeFormats,
      },
      programs.map(([steps, want]) => ({
        steps: checkProgram(steps),
        want: { kind: want === 'table' ? want : 'pixels' },
      })),
      { answered: (request) => seen.push(request) },
    )
    expect(cost.runs.map(({ requests }) => requests)).toEqual([[0, 1], [3]])
    for (const { work, plan } of cost.runs) expect(work).toEqual(plan.work)
    expect([...seen].sort()).toEqual([0, 1, 2, 3])
    for (const [i, made] of free.made.entries())
      if (i === 2)
        expect(answers[i]).toMatchObject({
          reason: {
            code: 'LIMIT_EXCEEDED',
            message: expect.stringMatching(/allow about \d+ MiB with maxWorkingBytes in "limits"/u),
          },
        })
      else expect(bytesOf(answers[i])).toEqual(bytesOf({ status: 'fulfilled', value: made }))
  })

  it('runs a result again alone when it is larger than expected', async () => {
    // Every second pixel is an object, which no plan can know. Their table needs 11 MB.
    const [across, down] = [768, 300]
    const dots = Uint8Array.from({ length: across * down }, (_, i) =>
      i % 2 === 0 && Math.floor(i / across) % 2 === 0 ? 1 : 0,
    )
    const programs: readonly Program[] = [
      [[{ threshold: { above: 0 } }, { objects: {} }], 'table'],
      [[{ blur: { sigma: 2 } }], 'pixels'],
    ]
    const data = npy(across, dots)
    const seen: string[] = []
    for (const mebibytes of [10, 11.2, 13]) {
      const limits = { maxWorkingBytes: Math.round(mebibytes * 2 ** 20) }
      const { answers, cost } = await runTogether(
        {
          select: { ...plane, limits },
          resolve: (options) => localInput(data, options),
          platform: async () => nodeFormats,
        },
        programs.map(([steps, want]) => ({
          steps: checkProgram(steps),
          want: { kind: want === 'table' ? want : 'pixels' },
        })),
      )
      expect(answers[1]?.status).toBe('fulfilled')
      seen.push(`${answers[0]?.status} ${cost.runs.map(({ requests }) => requests.join('+'))}`)
      if (answers[0]?.status === 'fulfilled')
        expect(answers[0].value.value).toMatchObject({ rowCount: (across * down) / 4 })
      else
        expect(answers[0]?.reason).toMatchObject({
          code: 'LIMIT_EXCEEDED',
          message: expect.stringContaining('needs about 11 MiB of working memory, and 10 MiB are'),
        })
    }
    expect(seen).toEqual(['rejected 0+1,0,0,0', 'fulfilled 0+1,0', 'fulfilled 0+1'])
  })

  it('takes smaller tiles when that saves work', async () => {
    const data = smallTiff({ width: 900, height: 700, bytesPerSample: 2, tile: [64, 64] })
    const limits = { maxWorkingBytes: 7.5 * 2 ** 20 }
    const steps = [{ blur: { sigma: 1.5 } }, { threshold: { below: 8000 } }, { objects: {} }]
    const plan = async (options: SessionOptions) => {
      const programs: readonly Program[] = [[[...steps, { outline: {} }], 'file']]
      const { made, cost, run } = await job(data, { dataset: 0, limits }, programs, options)
      expect(made).toEqual([])
      expect(cost.bytesRead).toBe(0)
      return { size: run.size, source: run.plan.work.pixels.source ?? 0 }
    }
    const large = await plan({ dry: true, size: 256 })
    const chosen = await plan({ dry: true })
    expect(chosen.size).toBeLessThan(256)
    expect(chosen.source).toBeLessThan(0.7 * large.source)
  })

  it('writes PNG, JPEG and WebP files, and a gray JPEG has one channel', async () => {
    const gray = npy(wide, Uint8Array.from(picture))
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      const { value } = await one(gray, [], { kind: 'file', format }, plane)
      if (!('bytes' in value)) throw Error('There is no file')
      expect([value.width, value.height, value.mimeType]).toEqual([wide, high, `image/${format}`])
      const { channels } = await sharp(value.bytes).metadata()
      expect(channels).toBe(format === 'webp' ? 3 : 1)
      if (format !== 'png') continue
      // Percentiles 1 and 99 of the samples become black and white.
      const shown = await sharp(value.bytes).extractChannel(0).raw().toBuffer()
      expect([Math.min(...shown), Math.max(...shown)]).toEqual([0, 255])
      expect(shown[picture.indexOf(124)]).toBe(255)
    }
    const small = await one(gray, [], { kind: 'file', format: 'webp', maxBytes: 300 }, plane)
    expect('bytes' in small.value && small.value.bytes.length).toBeLessThanOrEqual(300)
  })

  it('checks a program from its text alone', () => {
    const problem = (...steps: unknown[]) => {
      try {
        checkProgram(steps)
      } catch (error) {
        return error instanceof Error ? error.message : ''
      }
      return ''
    }
    expect(problem({ blur: { sigma: 1 } }, { objects: {} })).toMatch(
      /Step 2 \(objects\).*Use threshold/u,
    )
    expect(problem({ gaussian: { sigma: 1 } })).toContain('Use "blur"')
    expect(problem({ blur: { sigma: 1, radius: 3 } })).toContain('radius')
    expect(problem({ threshold: {} })).toContain('Set "above" or "below", or both')
    expect(problem({ threshold: { above: 'mean' } })).toContain("a number, 'otsu'")
    expect(problem({ threshold: { above: 1 } }, { outline: { on: 'smooth' } })).toContain(
      'Available images: source',
    )
    expect(problem({ threshold: { above: 'otsu' }, name: 'cells' }, { objects: {} })).toBe('')
  })
})

it('turns 64-bit samples around', () => {
  const bytes = Uint8Array.from({ length: 16 }, (_, i) => i)
  swapSampleBytes(bytes, 8)
  expect([...bytes]).toEqual([7, 6, 5, 4, 3, 2, 1, 0, 15, 14, 13, 12, 11, 10, 9, 8])
})
