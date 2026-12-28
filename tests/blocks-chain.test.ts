import { readFile } from 'node:fs/promises'
import { inspect } from 'node:util'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defineBlock,
  InspectionError,
  OpenChoiceError,
  openImage,
  type Program,
  run,
} from '../src/blocks/node.ts'
import { ChoiceError, convert } from '../src/convert/node.ts'
import type { ImageSource } from '../src/source.ts'
import { npy, plane } from './support/blocks-run.ts'

afterEach(() => vi.restoreAllMocks())

const [width, height] = [300, 220]
/** Squares of 10 pixels, 20 apart, with the number of their place as the value. */
const squares = Uint8Array.from({ length: width * height }, (_, i) => {
  const x = i % width
  const y = Math.floor(i / width)
  return x % 20 < 10 && y % 20 < 10 ? 40 + Math.floor(x / 20) + Math.floor(y / 20) : 0
})
const grid = npy(width, squares)
const open = () => openImage(grid, plane)
const objects = (image = open()) => image.threshold({ above: 0 }).objects()

/** A photo that is decoded from the top, with a count of the bytes that were read. */
function countedPhoto() {
  const png = new PNG({ width, height })
  for (let i = 0; i < squares.length; i++) png.data.fill(squares[i] ?? 0, i * 4, i * 4 + 3)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const bytes = new Uint8Array(PNG.sync.write(png))
  const source = {
    size: bytes.length,
    read: vi.fn(async (offset: number, length: number) => bytes.slice(offset, offset + length)),
  } satisfies ImageSource
  const taken = () => source.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)
  return { source, taken }
}

describe('an opening', () => {
  it('works with and without await, and reads nothing before a result', async () => {
    const { source } = countedPhoto()
    const image = openImage(source)
    const chain = image.threshold({ above: 0 }).objects()
    expect(source.read).not.toHaveBeenCalled()
    expect((await chain.table()).rowCount).toBe(165)
    const opened = await image
    expect(await image).toBe(opened)
    expect('then' in opened).toBe(false)
    expect(opened.toJSON()).toEqual(image.toJSON())
    expect((await opened.threshold({ above: 0 }).objects().table()).rowCount).toBe(165)
  })

  it('reports a bad file on await and with the first result, and nothing when it is unused', async () => {
    const lost = vi.fn()
    process.on('unhandledRejection', lost)
    try {
      const bad = openImage('tests/none.tif')
      bad.blur({ sigma: 1 })
      await new Promise((resolve) => setImmediate(resolve))
      await expect(bad.then(() => 'opened')).rejects.toThrow('There is no file at')
      await expect(bad.pixels()).rejects.toThrow('There is no file at')
      await expect(openImage(new Uint8Array(30)).look()).rejects.toBeInstanceOf(InspectionError)
      await new Promise((resolve) => setImmediate(resolve))
      expect(lost).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', lost)
    }
  })

  it('throws wrong options and wrong steps at once', () => {
    // @ts-expect-error There is no such option.
    expect(() => openImage(grid, { chanel: 1 })).toThrow('Unknown open field "chanel"')
    // @ts-expect-error A limit is a number.
    expect(() => openImage(grid, { limits: { maxPixels: '9' } })).toThrow('Set "maxPixels"')
    // @ts-expect-error There is no such limit.
    expect(() => openImage(grid, { limits: { memory: 9 } })).toThrow('Unknown limit "memory"')
    // @ts-expect-error A signal comes from an AbortController.
    expect(() => openImage(grid, { signal: true })).toThrow('AbortController')
    expect(() => open().blur({ sigma: -1 })).toThrow('Step 1 (blur) failed.')
    expect(() => open().objects().region({ x: 0, y: 0, width: 0, height: 1 })).toThrow('width')
    // @ts-expect-error A chain is open already.
    expect(() => openImage(open())).toThrow('This is an image that is open already')
  })

  it('gives no more results after close', async () => {
    const image = open()
    const chain = image.threshold({ above: 0 })
    await chain.close()
    await expect(image.pixels()).rejects.toThrow('This image was closed. Open it again.')
  })
})

describe('results', () => {
  it('says how to get one when a chain is printed', async () => {
    const image = open()
    expect(inspect(objects(image))).toBe(
      'Chain: source > threshold > objects. It has no result yet. Await table() to get one.',
    )
    const opened = await image
    expect(inspect(opened)).toContain('Chain: source. It has no result yet. Await file(), look()')
  })

  it('reads once for results that are asked for in the same turn', async () => {
    const one = countedPhoto()
    const alone = await objects(openImage(one.source)).table()
    const three = countedPhoto()
    const chain = objects(openImage(three.source))
    const [table, picture, look] = await Promise.all([
      chain.table(),
      chain.outline().file({ format: 'png' }),
      chain.outline().look(),
    ])
    expect(table.rows()).toEqual(alone.rows())
    expect([picture.width, picture.height, look.panels.length]).toEqual([width, height, 4])
    expect(three.taken()).toBe(one.taken())
    const plan = await chain.outline().explain({
      table: { format: 'csv' },
      picture: { format: 'png' },
    })
    expect(plan.runs).toMatchObject([{ outputs: ['table', 'picture'], decoderStarts: 1 }])
    await chain.table()
    expect(three.taken()).toBeGreaterThan(1.5 * one.taken())
  })

  it('answers the others when one fails or is stopped', async () => {
    const stop = new AbortController()
    const image = open()
    const work = [
      objects().table(),
      image.pixels({ signal: stop.signal }),
      image.subtractBackground({ size: 3 }).region({ x: 900, y: 0, width: 9, height: 9 }).pixels(),
      image.pixels(),
    ]
    stop.abort()
    const [table, stopped, outside, pixels] = await Promise.allSettled(work)
    expect([table?.status, pixels?.status]).toEqual(['fulfilled', 'fulfilled'])
    expect(stopped).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } })
    expect(outside).toMatchObject({ status: 'rejected', reason: { step: 2, block: 'region' } })
  })

  it('gives every named output as a file, and saves the outputs with the program', async () => {
    const outputs = {
      cells: { format: 'csv' },
      rows: { format: 'json' },
      mask: { from: 'bright', format: 'png' },
      picture: { format: 'webp', lossless: true },
    } as const
    const chain = open().threshold({ above: 50 }).as('bright').objects().outline()
    const made = await chain.results(outputs)
    const { cells, rows, mask, picture } = made
    expect(Object.keys(made)).toEqual(Object.keys(outputs))
    const lines = new TextDecoder().decode(cells?.bytes).trim().split(/\r?\n/u)
    const table = await chain.table()
    expect(lines).toHaveLength(table.rowCount + 1)
    expect(lines[0]).toMatch(/^label,x,y,width,height,.*,area,/u)
    expect(JSON.parse(new TextDecoder().decode(rows?.bytes)).rows).toHaveLength(table.rowCount)
    expect([cells, rows, mask, picture].map((file) => file?.mimeType)).toEqual([
      'text/csv',
      'application/json',
      'image/png',
      'image/webp',
    ])
    // The outline is not in the mask.
    expect(mask?.program.steps).toHaveLength(1)
    const png = PNG.sync.read(Buffer.from(mask?.bytes ?? []))
    expect(new Set(png.data)).toEqual(new Set([0, 255]))
    const saved: Program = JSON.parse(JSON.stringify({ ...chain.toJSON(), outputs }))
    const again = run(grid, saved)
    expect(again.toJSON().outputs).toEqual(outputs)
    expect(await again.results()).toEqual(made)
    // A chain that goes on has other outputs.
    expect(again.region({ x: 0, y: 0, width: 9, height: 9 }).toJSON().outputs).toBeUndefined()
    expect(() => run(grid, { ...saved, outputs: { a: { from: 'dark' } } })).toThrow(
      'Output "a" takes "dark", and no step has that name. Named steps: "bright".',
    )
    const list = JSON.parse(JSON.stringify({ ...saved, outputs: [{ format: 'webp' }] }))
    expect(() => run(grid, list)).toThrow('Set "outputs" to an object of named outputs')
    await expect(open().results({ a: { format: 'csv' } })).rejects.toThrow('needs a table')
    await expect(chain.file({ format: 'csv' } as never)).rejects.toThrow('results({ table:')
  })

  it('explains what is read and what is refused, from the headers', async () => {
    const input = npy(1600, new Uint8Array(1600 * 1200))
    const limits = { maxWorkingBytes: 3_600_000 }
    const chain = openImage(input, { ...plane, limits })
      .threshold({ above: 0 })
      .objects()
    const plan = await chain.explain({ table: { format: 'csv' }, picture: { format: 'webp' } })
    expect(plan.runs).toMatchObject([{ outputs: ['table'], decoderStarts: 0, repeatedPixels: 0 }])
    expect(plan.refused.picture).toContain('This job does not fit into 4 MiB of working memory.')
    expect(plan.report).toMatch(/^Pass 1: objects/u)
    expect(plan.report).toContain('\nRefused picture: This job')
    // The planned output works, and the refused one is refused.
    expect((await chain.table()).rowCount).toBe(0)
    await expect(chain.file({ format: 'webp' })).rejects.toThrow('does not fit')
  })
})

describe('reports', () => {
  it('says what was read and found, and what to check', async () => {
    const { report, exact, changes, program } = await openImage(countedPhoto().source)
      .threshold({ above: 45 })
      .objects()
      .table()
    expect(report.split('\n').slice(0, 2)).toEqual([
      expect.stringMatching(/^Input 300 x 220 color image\. Read at full size\./u),
      expect.stringMatching(/^1 threshold above 45: .*%/u),
    ])
    expect(report).toMatch(/^2 objects: \d+ found\./mu)
    expect(report).toContain('\nStep 1 (threshold) read the colors as gray.')
    expect([exact, changes]).toEqual([true, []])
    expect(program.library).toMatch(/^\d+\.\d+\.\d+$/u)
    const all = await open().threshold({ above: 255 }).objects().table()
    expect(all.report).toMatch(/^CHECK .*(?:nothing|No )/imu)
  })

  it('says that a slow read was repeated', async () => {
    let time = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (time += 600))
    const image = open()
    const note = 'Read again. Ask for results together to read once.'
    expect((await image.pixels()).report).not.toContain(note)
    expect((await image.pixels()).report).toContain(note)
    vi.restoreAllMocks()
    const quick = open()
    await quick.pixels()
    expect((await quick.pixels()).report).not.toContain(note)
  })
})

describe('look', () => {
  it('keeps the picture within 1,568 pixels a side, for any number of steps', async () => {
    let chain = open().threshold({ above: 0 })
    for (let i = 0; i < 11; i++) chain = chain.fillHoles()
    const { width, height, panels } = await chain.look({ panelSize: 1024 })
    expect(panels).toHaveLength(13)
    expect(Math.max(width, height)).toBeLessThanOrEqual(1568)
    for (const { area } of panels) {
      expect(area.x + area.width).toBeLessThanOrEqual(width)
      expect(area.y + area.height).toBeLessThanOrEqual(height)
    }
  })

  it('carries its program, also with letters outside ASCII', async () => {
    const { bytes, program, size } = await objects().as('Zellkerne µ').look()
    const chunks = Buffer.from(bytes)
    const start = chunks.indexOf('iTXtpurejsimage-program') + 4
    const text = chunks.subarray(start, start + chunks.readUInt32BE(start - 8))
    expect(JSON.parse(text.toString().replace(/^purejsimage-program\0{5}/u, ''))).toEqual(program)
    expect(size).toBe(bytes.length)
    // A strict reader checks every chunk.
    const { info } = await sharp(bytes, { failOn: 'warning' }).toBuffer({ resolveWithObject: true })
    expect(info.format).toBe('png')
    expect(PNG.sync.read(chunks).width).toBe(info.width)
  })

  it('shows one step or one part without making it smaller, with the same report', async () => {
    const region = { x: 20, y: 40, width: 100, height: 60 }
    const chain = objects()
    const look = await chain.look({ step: 1, region })
    const [panel] = look.panels
    expect(look.panels).toMatchObject([{ step: 1, block: 'threshold' }])
    const png = PNG.sync.read(Buffer.from(look.bytes))
    const { x = 0, y = 0, width: across = 0, height: down = 0 } = panel?.area ?? {}
    expect([across, down]).toEqual([100, 60])
    for (const [column, row] of [
      [0, 0],
      [9, 9],
      [10, 0],
      [21, 45],
      [99, 59],
    ] as const) {
      const marked = column % 20 < 10 && row % 20 < 10 ? 255 : 0
      expect(png.data[((y + row) * png.width + x + column) * 4]).toBe(marked)
    }
    const { report } = await open().threshold({ above: 0 }).pixels()
    expect((await chain.look({ step: 1 })).report).toBe(report)
    // The other pixels are not read, so the share is about this part.
    expect(look.report).toBe(`${report} in the part that is shown`)
    await expect(chain.look({ step: 5 })).rejects.toThrow('There is no step 5. Use 0 to 2.')
    await expect(chain.look({ panelSize: 9 })).rejects.toThrow('from 64 to 1024')
  })

  it('writes the row numbers on at most 60 objects', async () => {
    // The squares are 40 pixels wide here, so a number fits into each one.
    const large = Uint8Array.from({ length: 800 * 560 }, (_, i) =>
      (i % 800) % 80 < 40 && Math.floor(i / 800) % 80 < 40 ? 1 : 0,
    )
    const image = openImage(npy(800, large), plane).threshold({ above: 0 }).objects()
    const numbered = async (chain: typeof image, step: number) => {
      const { bytes, panels } = await chain.look({ step })
      const { data, width } = PNG.sync.read(Buffer.from(bytes))
      const { x = 0, y = 0 } = panels[0]?.area ?? {}
      let count = 0
      for (let row = 0; row < 7; row++)
        for (let column = 0; column < 10; column++) {
          const colors = new Set<number>()
          for (let i = 0; i < 1600; i++) {
            const at = (y + row * 80 + Math.floor(i / 40)) * width + x + column * 80 + (i % 40)
            colors.add(data.readUInt32BE(at * 4))
          }
          if (colors.size > 1) count++
        }
      return count
    }
    expect((await image.table()).rowCount).toBe(70)
    expect(await numbered(image, 2)).toBe(60)
    expect(await numbered(image.keep({ x: { max: 200 } }), 3)).toBe(21)
  })
})

describe('other names', () => {
  it('answers a name from another tool with the right one', () => {
    const image: object = open()
    const call = (name: string) => () => Reflect.apply(Reflect.get(image, name), image, [{}])
    expect(call('crop')).toThrow(
      'There is no method crop(). Use region({ x: 0, y: 0, width: 64, height: 64 }).',
    )
    for (const name in image) expect(name).not.toBe('crop')
    expect(call('grayscale')).toThrow('Use gray().')
    expect(call('gaussianBlur')).toThrow('Use blur({ sigma: 1 }).')
    expect(call('save')).toThrow('Use file().')
    expect(call('toCSV')).toThrow('Use results(')
    const steps = (step: object) => () =>
      run(grid, JSON.parse(JSON.stringify({ version: 1, steps: [step] })))
    expect(steps({ crop: {} })).toThrow('There is no block "crop". Use "region", such as {"region"')
    expect(steps({ table: {} })).toThrow('Use table() on the chain.')
    expect(steps({ sharpness: {} })).toThrow('Available blocks: region, ')
  })
})

describe('files with several images', () => {
  // tests/fixtures/datasets/make.py writes these with netCDF4, h5py and tifffile.
  it.each([
    [
      'product.nc',
      'This file has 2 images. Set "dataset" to 0 (flags, 24 x 18) or 1 (temperature, 24 x 18, K). 2 other datasets hold one line or one value: x and y.',
      [
        { dataset: 0, name: 'flags', size: [24, 18], axes: {} },
        { dataset: 1, name: 'temperature', size: [24, 18], axes: {}, unit: 'K' },
      ],
      // The measurement and not its flags: 0.5 x 74 + 200.
      { dataset: 1, maximum: 237 },
    ],
    [
      'volumes.h5',
      'This file has 2 images. Set "dataset" to 0 (first/image, 24 x 18) or 1 (second/image, 10 x 9). Another dataset holds one line or one value: wavelength.',
      [
        { dataset: 0, name: 'first/image', size: [24, 18], axes: { axis0: 5 } },
        { dataset: 1, name: 'second/image', size: [10, 9], axes: {} },
      ],
      { dataset: 0, maximum: 74 },
    ],
    [
      'sizes.tif',
      'This file has 2 images. Set "dataset" to 0 (TIFF image series 1, 24 x 18) or 1 (TIFF image series 2, 10 x 9).',
      [
        { dataset: 0, name: 'TIFF image series 1', size: [24, 18], axes: {} },
        { dataset: 1, name: 'TIFF image series 2', size: [10, 9], axes: {} },
      ],
      { dataset: 0, maximum: 74 },
    ],
  ])('names the images of %s and suggests one', async (name, message, choices, right) => {
    const file = `tests/fixtures/datasets/${name}`
    const chain = openImage(file).statistics()
    const error: unknown = await chain.table().catch((reason: unknown) => reason)
    if (!(error instanceof OpenChoiceError)) throw error
    expect(error).toMatchObject({ code: 'CHOOSE_DATASET', message, choices })
    expect(error.suggested).toMatchObject({ open: { dataset: right.dataset } })
    expect((await run(file, error.suggested).table()).row(0).max).toBe(right.maximum)

    const asked: unknown = await convert(file, { format: 'npy' }).catch((reason: unknown) => reason)
    if (!(asked instanceof ChoiceError) || !asked.suggested) throw asked
    expect(asked).toMatchObject({ code: 'CHOOSE_DATASET', message, choices })
    expect((await convert(file, asked.suggested)).recipe.dataset).toBe(right.dataset)

    const second = openImage(file, error.suggested.open).mask({ with: openImage(file) })
    await expect(second.pixels()).rejects.toThrow(message)
  })

  it('suggests a program that runs', async () => {
    const stack = await readFile('tests/fixtures/program-checks/stack.tif')
    const image = openImage(stack, { name: 'stack.tif' })
    const chain = image.threshold({ above: 280 }).objects()
    for (const ask of [
      () => chain.table(),
      () => chain.explain(),
      () => chain.look(),
      () => run(stack, chain.toJSON()).table(),
    ]) {
      const error: unknown = await ask().catch((reason: unknown) => reason)
      if (!(error instanceof OpenChoiceError)) throw error
      expect(error).toMatchObject({ code: 'CHOOSE_PLANE', choices: expect.any(Array) })
      const { suggested } = error
      expect(suggested.steps).toEqual(chain.toJSON().steps)
      expect(JSON.parse(JSON.stringify(error)).suggested).toEqual(suggested)
      expect((await run(stack, suggested).table()).rowCount).toBeGreaterThan(0)
    }
    await expect(image.then(() => 'opened')).rejects.toBeInstanceOf(OpenChoiceError)
    // A wrong name gets the right ones, and no advice about the file.
    const wrong = openImage(stack, { axes: ['x', 'depth'] }).pixels()
    await expect(wrong).rejects.toThrow(/Set "axes" to two of .*"x" \(\d+\).*\.$/u)
    // Everything that was chosen stays.
    const failure = openImage(stack, { at: { z: 1 } }).pixels()
    await expect(failure).rejects.toMatchObject({
      suggested: { open: { at: { z: 1 }, channel: 0 } },
    })
    // Position 0 of a stack or a series is used without a question, and the report says so.
    const { report } = await openImage(stack, { channel: 1 }).pixels()
    expect(report).toContain('CHECK The file has 5 positions along z, and none was chosen.')
    expect((await openImage(stack, { channel: 1, at: { z: 0 } }).pixels()).report).not.toContain(
      'CHECK',
    )
    // A choice that is complete and wrong is no question.
    await expect(openImage(stack, { channel: 9, at: { z: 0 } }).pixels()).rejects.toThrow(
      /9|channel/u,
    )
  })
})

describe('chains as parameters', () => {
  it('takes a chain of the same or of another file, with its custom blocks', async () => {
    const half = defineBlock({
      name: 'test.half',
      neighbours: 0,
      parameters: {},
      run(input, output, _, { width, height, start, stride }) {
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++)
            output[y * width + x] = (input[start + y * stride + x] ?? 0) / 2
      },
    })
    const image = open()
    const other = openImage(
      npy(
        width,
        squares.map((value) => value * 2),
      ),
      plane,
    )
    const chain = image.calculate({
      formula: 'image - other + own',
      with: { other: other.use(half), own: image.blur({ sigma: 1 }) },
    })
    const [difference, blurred] = await Promise.all([
      chain.pixels(),
      image.blur({ sigma: 1 }).pixels(),
    ])
    expect(Float32Array.from(difference.data, Number)).toEqual(blurred.data)
    expect(JSON.stringify(chain)).toContain('"file":"')
    // Another program needs the file and the block again.
    expect(() => run(grid, chain.toJSON())).toThrow('test.half')
  })
})

it('saves the same steps when the host lacks structuredClone', () => {
  const chain = objects()
  const saved = chain.toJSON()
  vi.stubGlobal('structuredClone', undefined)
  try {
    expect(chain.toJSON()).toEqual(saved)
    expect(chain.toJSON().steps).not.toBe(saved.steps)
  } finally {
    vi.unstubAllGlobals()
  }
})
