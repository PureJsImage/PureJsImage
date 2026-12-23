import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { run as replay } from '../src/blocks/node.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import { chooseImage } from '../src/convert/choice.ts'
import { convertCommand } from '../src/convert/cli.ts'
import { convert as convertPortable } from '../src/convert/index.ts'
import {
  ChoiceError,
  type ConvertRecipe,
  convert,
  convertMany,
  explainConvert,
} from '../src/convert/node.ts'
import { checkRecipe } from '../src/convert/recipe.ts'
import { createImageLibrary } from '../src/index.ts'
import { discover } from '../src/inspect/discover.ts'
import { type Session, withInput } from '../src/inspect/inspect.ts'
import { localInput } from '../src/inspect/node-input.ts'
import type { ImageSink } from '../src/sink.ts'
import { tiff } from './support/programs/files.ts'
import { readTiff } from './support/programs/read-values.ts'

const images = createImageLibrary(allCodecs)
const lif = 'tests/fixtures/scientific-containers/stack.lif'
const [width, height] = [120, 80]

/** Smooth color with noise, so it compresses like a photo. The same pixels every time. */
function photoPixels(channels: 3 | 4) {
  const data = new Uint8Array(width * height * channels)
  let seed = 7
  for (let i = 0; i < width * height; i++) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let c = 0; c < 3; c++) {
      seed = (seed * 48271) % 2147483647
      data[i * channels + c] =
        110 + 70 * Math.sin((x + 9 * c) / 14) * Math.cos(y / 11) + 40 * (seed / 2147483647)
    }
    if (channels === 4) data[i * channels + 3] = Math.min(255, x * 3)
  }
  return data
}
const raw = (channels: 3 | 4) => sharp(photoPixels(channels), { raw: { width, height, channels } })
const gps = { IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '44/1 27/1 0/1' } }

/** Flat areas with sharp edges, like a window with text. */
const screenshot = () =>
  sharp({ create: { width, height, channels: 3, background: '#f4f4f4' } })
    .composite([
      {
        input: { create: { width: 70, height: 6, channels: 3, background: '#202020' } },
        top: 9,
        left: 8,
      },
      {
        input: { create: { width: 40, height: 30, channels: 3, background: '#3060c0' } },
        top: 30,
        left: 20,
      },
    ])
    .png()
    .toBuffer()

// Comparing long arrays item by item is slow.
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0
const codes = ({ changes }: { changes: readonly { code: string }[] }) =>
  changes.map(({ code }) => code)
const failure = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error : undefined),
  )

const files: Record<'jpeg' | 'turned' | 'clear' | 'screen' | 'gps', Uint8Array> = {
  jpeg: new Uint8Array(),
  turned: new Uint8Array(),
  clear: new Uint8Array(),
  screen: new Uint8Array(),
  gps: new Uint8Array(),
}
beforeAll(async () => {
  files.jpeg = await raw(3).jpeg({ quality: 92 }).toBuffer()
  files.turned = await raw(3).withMetadata({ orientation: 6 }).jpeg({ quality: 92 }).toBuffer()
  files.clear = await raw(4).png().toBuffer()
  files.screen = await screenshot()
  files.gps = await raw(3).withExif(gps).jpeg({ quality: 92 }).toBuffer()
})

describe('convert recipe', () => {
  it('suggests the closest option before opening the input', async () => {
    const options = { name: 'photo.png', reder: 'png' }
    await expect(convertPortable(new Uint8Array(), { format: 'png' }, options)).rejects.toThrow(
      'Valid options: reader, name, companions, limits, signal, codecs, sink.',
    )
  })

  it.each<[unknown, RegExp]>([
    [undefined, /Pass a recipe object/u],
    [{}, /Set "format", or set "accept"/u],
    [{ format: 'webp', maxWidth: 9 }, /"maxWidth"\. Use "width"/u],
    [{ format: 'webp', colormap: 'magma' }, /Use "palette"/u],
    [{ format: 'webp', level: 1 }, /There is no "level"/u],
    [{ format: 'webp', limits: {} }, /Pass it in the third argument/u],
    [{ format: 'webp', wobble: 1 }, /Valid fields: version, dataset/u],
    [{ format: 'jpg' }, /"format" is "jpg"\. Use "jpeg"/u],
    [{ format: 'webp', width: 10.5 }, /"width" is 10\.5\. Use a whole number of at least 1/u],
    [{ format: 'webp', width: 10, fit: 'cover' }, /needs both "width" and "height"/u],
    [{ format: 'webp', quality: 80, lossless: true }, /"quality" or "lossless", not both/u],
    [{ format: 'png', quality: 80 }, /"png" has no "quality" setting/u],
    [{ format: 'jpeg', lossless: true }, /"jpeg" has no "lossless" setting/u],
    [{ format: 'jpeg', accept: ['png'] }, /"format" or "accept", not both/u],
    [{ format: 'npy', palette: 'magma' }, /keeps the values of the file/u],
    [{ format: 'png', range: [5, 1] }, /Set "range" to/u],
    [{ format: 'png', version: 2 }, /Recipe version 2 is not supported/u],
  ])('explains %j', (recipe, message) => {
    expect(() => checkRecipe(recipe)).toThrow(message)
  })

  it('drops fields set to undefined and copies the rest', () => {
    const recipe = { format: 'webp', width: undefined, at: { z: 1 } }
    const checked = checkRecipe(recipe)
    expect(checked).toStrictEqual({ format: 'webp', at: { z: 1 } })
    expect(checked.at).not.toBe(recipe.at)
  })
})

describe('convert photos', () => {
  it('equals the hand-written pipeline and gives the same bytes from its returned recipe', async () => {
    const cases: [
      keyof typeof files,
      ConvertRecipe,
      (image: Opened) => { toBuffer(): Promise<Uint8Array> },
    ][] = [
      [
        'jpeg',
        { format: 'webp', width: 60 },
        (i) => i.resize({ width: 60, withoutEnlargement: true }).webp({ quality: 80 }),
      ],
      ['turned', { format: 'png' }, (i) => i.png()],
      [
        'turned',
        { format: 'jpeg', width: 30, height: 30, fit: 'cover', quality: 60 },
        (i) => i.resize({ width: 30, height: 30, fit: 'cover' }).jpeg({ quality: 60 }),
      ],
      [
        'clear',
        { format: 'jpeg', background: '#102030' },
        (i) => i.jpeg({ quality: 80, background: '#102030' }),
      ],
      ['clear', { format: 'webp', quality: 50 }, (i) => i.webp({ quality: 50 })],
    ]
    for (const [name, recipe, hand] of cases) {
      const input = files[name]
      const result = await convert(input, recipe)
      const image = (await images.open(input, { colorOutput: 'srgb' })).autoOrient()
      expect(same(result.bytes, await hand(image).toBuffer()), JSON.stringify(recipe)).toBe(true)
      const again = await convert(input, result.recipe)
      expect(same(again.bytes, result.bytes)).toBe(true)
      expect(again.recipe).toEqual(result.recipe)
    }
  })

  it('cuts the region from the upright picture', async () => {
    const region = { x: 10, y: 20, width: 40, height: 50 }
    const { bytes } = await convert(files.turned, { format: 'png', region })
    const cut = await sharp(files.turned)
      .autoOrient()
      .extract({ left: 10, top: 20, width: 40, height: 50 })
      .raw()
      .toBuffer()
    const ours = await sharp(bytes).raw().toBuffer()
    // Both decode the same JPEG, with a rounding of their own.
    expect(Math.max(...ours.map((value, i) => Math.abs(value - (cut[i] ?? 0))))).toBeLessThan(6)
    await expect(
      convert(files.turned, { format: 'png', region: { ...region, x: 60 } }),
    ).rejects.toThrow('outside the picture of 80 x 120 upright pixels')
  })

  it('says what the output no longer carries', async () => {
    const turned = await convert(files.turned, { format: 'webp' })
    expect(codes(turned)).toEqual(['TURNED', 'METADATA_DROPPED'])
    expect([turned.width, turned.height]).toEqual([80, 120])
    const placed = await convert(files.gps, { format: 'webp' })
    expect(placed.changes[0]?.message).toContain('the GPS position')
    const filled = await convert(files.clear, { format: 'jpeg' })
    expect(codes(filled)).toEqual(['ALPHA_FLATTENED'])
    expect(codes(await convert(files.clear, { format: 'webp' }))).toEqual([])
    const flat = await sharp({ create: { width: 9, height: 9, channels: 3, background: '#123' } })
      .png()
      .toBuffer()
    expect(codes(await convert(flat, { format: 'webp' }))).toEqual(['BLANK_OUTPUT'])
    const wide = await raw(3).toColourspace('rgb16').png().toBuffer()
    expect(codes(await convert(wide, { format: 'jpeg' }))).toEqual(['PRECISION_REDUCED'])
    expect(codes(await convert(wide, { format: 'png' }))).toEqual([])
    const gainMap = 'libavif-seine-sdr-gainmap-srgb-icc.avif'
    const bright = await convert(`benchmark/corpus/files/avif/${gainMap}`, { format: 'jpeg' })
    expect(codes(bright)).toEqual(['PICTURES_DROPPED', 'METADATA_DROPPED'])
    const icon = 'benchmark/corpus/files/ico-mixed-16-32-256.ico'
    const { changes } = await convert(icon, { format: 'png' })
    expect(changes[0]).toEqual({
      code: 'PICTURES_DROPPED',
      message: 'The file holds 2 more versions of the icon. The output has the largest one.',
    })
  })

  it('shows gray with 16 bits next to its opacity without asking', async () => {
    const samples = Uint16Array.of(0, 65535, 32768, 40000, 65535, 0)
    const raster = { width: 3, height: 1, channels: 2, type: 'uint16' } as const
    const file = tiff({ ...raster, sample: (x, _y, c) => samples[2 * x + c] ?? 0 })
    const { bytes, changes } = await convert(file, { format: 'png', range: [0, 65535] })
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    expect(info.channels).toBe(4)
    expect([...data]).toEqual([0, 0, 0, 255, 128, 128, 128, 156, 255, 255, 255, 0])
    expect(changes.map(({ code }) => code)).toEqual(['VALUES_TO_COLORS', 'PRECISION_REDUCED'])
    const kept = await convert(file, { format: 'tiff' })
    expect(Uint16Array.from(readTiff(kept.bytes ?? new Uint8Array()).data)).toEqual(samples)
    await expect(
      convert(tiff({ ...raster, channels: 5, sample: () => 9 }), { format: 'png' }),
    ).rejects.toMatchObject({ code: 'CHOOSE_COMPONENT', suggested: { component: 0 } })
  })

  it('never enlarges and keeps the shape within a number of pixels', async () => {
    const large = await convert(files.jpeg, { format: 'png', width: 500, height: 500 })
    expect([large.width, large.height, large.exact]).toEqual([120, 80, true])
    const small = await convert(files.jpeg, { format: 'png', maxPixels: 2400 })
    expect([small.width, small.height, small.exact]).toEqual([60, 40, false])
    const square = await convert(files.jpeg, {
      format: 'png',
      width: 200,
      height: 200,
      fit: 'cover',
    })
    expect([square.width, square.height]).toEqual([80, 80])
  })
})

type Opened = ReturnType<Awaited<ReturnType<typeof images.open>>['autoOrient']>

describe('convert in the portable build', () => {
  it('gives the pixels of the Node.js build', async () => {
    const recipe = { format: 'png', width: 70, maxPixels: 3000 } as const
    const pixels = async ({ bytes }: { bytes: Uint8Array }) => sharp(bytes).raw().toBuffer()
    const portable = await convertPortable(files.turned, recipe)
    const node = await convert(files.turned, recipe)
    expect(same(await pixels(portable), await pixels(node))).toBe(true)
    expect(portable.recipe).toEqual(node.recipe)
  })
})

describe('convert size limits', () => {
  it('lowers the quality before the size and never passes the limit', async () => {
    const free = await convert(files.jpeg, { format: 'jpeg', quality: 90 })
    const lowest = await convert(files.jpeg, { format: 'jpeg', quality: 50 })
    for (const share of [0.9, 0.5, 0.3, 0.2]) {
      const maxBytes = Math.floor(free.size * share)
      const result = await convert(files.jpeg, { format: 'jpeg', quality: 90, maxBytes })
      expect(result.bytes.length).toBeLessThanOrEqual(maxBytes)
      expect(result.size).toBe(result.bytes.length)
      expect(codes(result)).toContain('QUALITY_CHOSEN')
      // The picture only gets smaller when quality 50 does not fit at the full size.
      if (result.width < width) expect(lowest.size).toBeGreaterThan(maxBytes)
      expect(same((await convert(files.jpeg, result.recipe)).bytes, result.bytes)).toBe(true)
    }
    const text = await convert(files.jpeg, { format: 'webp', maxBase64Bytes: 1000 })
    expect(Buffer.from(text.bytes).toString('base64').length).toBeLessThanOrEqual(1000)
  })

  it('says how close it came when no file fits', async () => {
    const error = await failure(convert(files.jpeg, { format: 'jpeg', maxBytes: 100 }))
    expect(error).toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(error?.message).toMatch(
      /^No file fits in 100 bytes\. The smallest was [\d,]+ bytes: JPEG at quality \d+, 32 x 21 pixels\. Raise the limit\.$/u,
    )
    const fixed = { format: 'png', width: 40, height: 40, fit: 'cover', maxBytes: 100 } as const
    await expect(convert(files.jpeg, fixed)).rejects.toThrow('set a smaller width and height')
  })
})

describe('convert to what a receiver accepts', () => {
  const accept = ['png', 'jpeg', 'webp'] as const

  it('picks the format from the pixels', async () => {
    const format = async (input: Uint8Array, list: ConvertRecipe['accept'] = accept) =>
      (await convert(input, { accept: list, width: 100 })).recipe.format
    expect(await format(files.screen)).toBe('png')
    expect(await format(files.jpeg)).toBe('jpeg')
    expect(await format(files.clear)).toBe('webp')
    expect(await format(files.clear, ['jpeg'])).toBe('jpeg')
  })

  it('replays the border color of a contained photo', async () => {
    const made = await convert(files.clear, {
      format: 'png',
      width: 31,
      height: 42,
      fit: 'contain',
      background: '#ff8800',
    })
    if (!made.program) throw Error('Missing program')
    const { picture } = await replay(files.clear, made.program).results()
    if (!picture?.bytes) throw Error('Missing picture')
    const pixels = (bytes: Uint8Array) => sharp(bytes).ensureAlpha().raw().toBuffer()
    expect((await pixels(picture.bytes)).equals(await pixels(made.bytes))).toBe(true)
  })

  it('replays fitting files only with an exact encoder and without the original byte cap', async () => {
    for (const input of [files.clear, await raw(3).webp({ lossless: true }).toBuffer()]) {
      const made = await convert(input, { accept, maxBytes: input.length })
      expect(made.unchanged).toBe(true)
      const { program } = made
      if (!program) throw Error('Missing lossless program')
      expect(program.outputs?.picture).toEqual(
        made.mimeType === 'image/png' ? { format: 'png' } : { format: 'webp', lossless: true },
      )
      const { picture } = await replay(input, program).results()
      if (!picture?.bytes) throw Error('Missing picture')
      const pixels = (data: Uint8Array) => sharp(data).ensureAlpha().raw().toBuffer()
      expect(await pixels(picture.bytes)).toEqual(await pixels(input))
    }
  })

  it('offers just the recipe for unchanged lossy pictures', async () => {
    for (const input of [files.jpeg, await raw(3).webp().toBuffer()]) {
      for (const made of [
        await convert(input, { accept }),
        await explainConvert(input, { accept }),
      ]) {
        expect(made.unchanged).toBe(true)
        expect(made).not.toHaveProperty('program')
        expect(made.report).toContain('Use "recipe"')
        expect(same((await convert(input, made.recipe)).bytes, input)).toBe(true)
      }
    }
  })

  it('returns a file that already fits, but never one with a GPS position', async () => {
    const input = files.jpeg.slice()
    const fits = await convert(input, { accept, maxBytes: 100_000 })
    expect(fits).toMatchObject({
      unchanged: true,
      exact: true,
      changes: [],
      mimeType: 'image/jpeg',
    })
    expect(same(fits.bytes, files.jpeg)).toBe(true)
    // The result does not share memory with the input.
    expect(fits.bytes.buffer).not.toBe(input.buffer)
    for (const input of [files.gps, files.turned])
      expect((await convert(input, { accept })).unchanged).toBe(false)
    // A phone can append a second photo, with a position of its own.
    const two = Buffer.concat([files.jpeg, files.gps])
    expect((await convert(two, { accept })).unchanged).toBe(false)
    const clean = await convert(files.gps, { accept })
    expect((await sharp(clean.bytes).metadata()).exif).toBeUndefined()
  })
})

describe('convert animations', () => {
  it('keeps every frame when the format can, and reports the loss when it cannot', async () => {
    const frame = (background: string) =>
      sharp({ create: { width: 20, height: 10, channels: 3, background } })
        .png()
        .toBuffer()
    const animation = await sharp([await frame('red'), await frame('blue'), await frame('lime')], {
      join: { animated: true },
    })
      .gif()
      .toBuffer()
    const kept = await convert(animation, { format: 'webp' })
    expect((await sharp(kept.bytes, { animated: true }).metadata()).pages).toBe(3)
    expect(codes(kept)).not.toContain('FRAMES_DROPPED')
    // A program works on one picture, so the report sends the reader to the recipe.
    expect(kept).not.toHaveProperty('program')
    expect(await explainConvert(animation, { format: 'webp' })).not.toHaveProperty('program')
    expect(kept.report).toContain('Use "recipe"')
    expect(same((await convert(animation, kept.recipe)).bytes, kept.bytes)).toBe(true)
    const still = await convert(animation, { format: 'jpeg' })
    expect(codes(still)).toContain('FRAMES_DROPPED')
    expect(still.report).not.toContain('"program"')
    expect(still.recipe.frame).toBe(0)
    const numbers = await convert(animation, { format: 'tiff', frame: 1 })
    expect(numbers.report).toContain('The file has 3 frames. The output holds frame 1.')
    const last = await convert(animation, { format: 'png', frame: 2 })
    expect([...(await sharp(last.bytes).raw().toBuffer()).subarray(0, 3)]).toEqual([0, 255, 0])
    await expect(convert(animation, { format: 'png', frame: 3 })).rejects.toThrow(
      'a number from 0 to 2',
    )
  })
})

describe('convert outputs', () => {
  it('makes several files that equal the single ones', async () => {
    const recipes = {
      small: { format: 'webp', width: 40 },
      square: { format: 'jpeg', width: 30, height: 30, fit: 'cover' },
      tight: { format: 'jpeg', maxBytes: 1500 },
      part: { format: 'png', region: { x: 1, y: 2, width: 9, height: 8 } },
    } as const satisfies Record<string, ConvertRecipe>
    const many = await convertMany(files.turned, recipes)
    expect(Object.keys(many)).toEqual(Object.keys(recipes))
    for (const name of ['small', 'square', 'tight', 'part'] as const)
      expect(many[name]).toEqual(await convert(files.turned, recipes[name]))
    await expect(convertMany(files.jpeg, { bad: { format: 'png', quality: 3 } })).rejects.toThrow(
      'bad: "png" has no "quality"',
    )
  })

  it('keeps more than 8 bits in a PNG next to outputs that cannot hold them', async () => {
    const deep = 'benchmark/corpus/files/avif/coded-lossless-12bpc-yuv420-32x24.avif'
    const recipes = {
      original: { format: 'png' },
      half: { format: 'png', width: 16 },
      thumbnail: { format: 'jpeg', width: 10 },
      small: { format: 'webp', width: 20 },
    } as const satisfies Record<string, ConvertRecipe>
    const many = await convertMany(deep, recipes)
    for (const name of ['original', 'half', 'thumbnail', 'small'] as const) {
      expect(many[name]).toEqual(await convert(deep, recipes[name]))
      // The saved recipe gives the same file again.
      expect((await convert(deep, many[name].recipe)).bytes).toEqual(many[name].bytes)
    }
    for (const { bytes, changes } of [many.original, many.half]) {
      // Byte 24 of a PNG is its bit depth.
      expect(bytes[24]).toBe(16)
      expect(changes.map(({ code }) => code)).not.toContain('PRECISION_REDUCED')
    }
  })

  it('keeps the color of transparent pixels in an output of the same size', async () => {
    const file = 'benchmark/corpus/files/webp-lossless-tux-386x395.webp'
    const pixels = async (bytes: Uint8Array) =>
      (await (await images.open(bytes)).toRaw({ format: 'rgba8' })).data
    const alone = await convert(file, { format: 'png' })
    const { full } = await convertMany(file, {
      full: { format: 'png' },
      small: { format: 'jpeg', width: 40 },
    })
    expect(await pixels(full.bytes)).toEqual(await pixels(alone.bytes))
    expect(full.exact).toBe(true)
  })

  it('writes to a sink, and aborts it once when it fails', async () => {
    const calls: string[] = []
    const chunks: Uint8Array[] = []
    const sink: ImageSink = {
      async write(chunk) {
        chunks.push(Uint8Array.from(chunk))
      },
      async close() {
        calls.push('close')
      },
      async abort() {
        calls.push('abort')
      },
    }
    const recipe = { format: 'webp', width: 50 } as const
    const facts = await convert(files.jpeg, recipe, { sink })
    expect(facts).not.toHaveProperty('bytes')
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual((await convert(files.jpeg, recipe)).bytes)
    expect(calls.splice(0)).toEqual(['close'])
    const broken = files.jpeg.slice(0, 700)
    for (const work of [
      () => convert(broken, recipe, { sink }),
      () => convert(files.jpeg, { format: 'jpeg', maxBytes: 50 }, { sink }),
      () => convert(files.jpeg, { format: 'png', quality: 3 }, { sink }),
    ]) {
      await expect(work()).rejects.toThrow()
      expect(calls.splice(0)).toEqual(['abort'])
    }
  })

  it('explains the work without decoding', async () => {
    const recipe = { format: 'jpeg', width: 30 } as const
    const plan = await explainConvert(files.turned, recipe)
    const {
      width,
      height,
      recipe: finished,
      program,
      changes,
    } = await convert(files.turned, recipe)
    expect(plan).toMatchObject({ width, height, recipe: finished, program, changes })
    expect(plan.reads.region).toEqual({ x: 0, y: 0, width: 120, height: 80 })
    expect(program).toEqual({
      version: 1,
      steps: [{ resize: { width: 30, fit: 'inside' } }],
      outputs: { picture: { format: 'jpeg', quality: 80 } },
    })
  })
})

describe('convert choices', () => {
  it('lists the images and suggests a recipe that needs no further choice', async () => {
    const error = await failure(convert(lif, { format: 'png', width: 64 }))
    if (!(error instanceof ChoiceError)) throw new Error('Expected a choice')
    const { code, choices, suggested } = JSON.parse(JSON.stringify(error))
    expect(code).toMatch(/^CHOOSE_/u)
    expect(choices.length).toBeGreaterThan(0)
    expect(suggested).toMatchObject({ format: 'png', width: 64 })
    const first = await convert(lif, suggested)
    const second = await convert(lif, { format: 'png', width: 64, choose: 'suggested' })
    expect(Buffer.compare(first.bytes, second.bytes)).toBe(0)
    expect(second.recipe).toEqual(first.recipe)
  })

  /** The settled recipe and what it leaves out, before the engine runs. */
  const chosen = async (path: string, recipe: ConvertRecipe) => {
    const { input, options } = await localInput(path, {})
    return withInput(input, options, (session) => chooseImage(session, recipe, {}), discover)
  }
  const containers = 'tests/fixtures/scientific-containers'

  it('takes the scan of a slide and names the pictures beside it', async () => {
    const { recipe, changes } = await chosen(`${containers}/joints.bif`, { format: 'png' })
    expect(recipe).toEqual({ format: 'png', dataset: 0 })
    expect(changes).toEqual([
      { code: 'DATASETS_DROPPED', message: expect.stringContaining('The output holds image 0.') },
    ])
    // Two scans need a choice, with the picture of the whole glass listed as well.
    const error = await failure(chosen(`${containers}/areas.scn`, { format: 'png' }))
    expect(error).toMatchObject({
      code: 'CHOOSE_DATASET',
      choices: [{ size: [20, 18] }, { size: [12, 8] }, { size: [16, 16] }],
      suggested: { format: 'png', dataset: 0 },
    })
  })

  it('asks for every open axis and checks the given ones', async () => {
    const path = `${containers}/channels.scn`
    const format = 'png'
    await expect(chosen(path, { format })).rejects.toMatchObject({
      code: 'CHOOSE_PLANE',
      choices: [
        { axis: 'channel', length: 2 },
        { axis: 'z', length: 2 },
      ],
      suggested: { format, at: { z: 1 }, channel: 0 },
    })
    const { recipe, changes } = await chosen(path, { format, at: { z: 0 }, channel: 1 })
    expect(recipe).toMatchObject({ at: { z: 0 }, channel: 1 })
    expect(codes({ changes })).toContain('PLANES_DROPPED')
    await expect(chosen(path, { format, at: { q: 0 } })).rejects.toThrow('Unknown axis "q"')
    await expect(chosen(path, { format, channel: 2 })).rejects.toThrow('Use 0 or 1.')
    await expect(chosen(path, { format, dataset: 7 })).rejects.toThrow('"dataset"')
    const accepted = await chosen(path, { format, choose: 'suggested' })
    expect(accepted.recipe).toMatchObject({ at: { z: 1 }, channel: 0 })
    expect(accepted.changes[0]?.message).toContain('Nothing was chosen')
  })

  it('tells a single line of values from an image, and asks once for a stack', async () => {
    const array = (shape: readonly number[], columns = 'False') => {
      const text = `{'descr': '<f4', 'fortran_order': ${columns}, 'shape': (${shape.join()},), }`
      const values = new Float32Array(shape.reduce((product, length) => product * length, 1))
      const head = [Uint8Array.of(0x93, 78, 85, 77, 80, 89, 1, 0, 118, 0), text.padEnd(117), '\n']
      return new File([...head, values], 'values.npy')
    }
    await expect(convert(array([50]), { format: 'png' })).rejects.toMatchObject({
      code: 'NOT_AN_IMAGE',
    })
    // An empty list can also mean an image that the reader cannot decode.
    const { input, options } = await localInput(`${containers}/channels.scn`, {})
    const choose = (session: Session) => {
      if (session.opened.kind !== 'native') throw new Error('Expected a native document')
      const document = { ...session.opened.document, datasets: [] }
      return chooseImage(
        { ...session, opened: { ...session.opened, document } },
        { format: 'png' },
        {},
      )
    }
    const empty = withInput(input, options, choose, discover)
    await expect(empty).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    await expect(convert(array([4, 5, 6]), { format: 'png' })).rejects.toMatchObject({
      message: 'This image has more than one plane. Set "at.axis0" to 0, 1, 2 or 3.',
      suggested: { axes: ['axis2', 'axis1'], at: { axis0: 2 } },
    })
    // The picture does not depend on the order in which NumPy stored the samples.
    for (const columns of ['False', 'True']) {
      const { input, options } = await localInput(array([5, 6], columns), {})
      const choose = (session: Session) => chooseImage(session, { format: 'npy' }, {})
      const { recipe } = await withInput(input, options, choose, discover)
      expect(recipe).toMatchObject({ axes: ['axis1', 'axis0'] })
    }
  })

  it('treats 16-bit gray as measured values and names the opt-in for HEIC', async () => {
    const gray = await raw(3).toColourspace('grey16').png().toBuffer()
    const { kind, recipe } = await convert(gray, { format: 'png' })
    expect(kind).toBe('values')
    expect(recipe.range).toHaveLength(2)
    const heic = Buffer.from('0000001866747970686569630000000068656963', 'hex')
    await expect(
      convert(Buffer.concat([heic, Buffer.alloc(64)]), { format: 'png' }),
    ).rejects.toThrow('purejsimage/codecs/experimental/heic')
  })
})

describe('convert command', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'purejsimage-convert-'))
    await writeFile(join(folder, 'photo.jpg'), files.turned)
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))
  const { signal } = new AbortController()
  const run = (...args: string[]) => convertCommand(args, signal)

  it('writes a new file and never replaces one', async () => {
    const photo = join(folder, 'photo.jpg')
    const output = join(folder, 'small.webp')
    const facts = await run(photo, output, '--width', '40', '--max-bytes', '900')
    if (!('recipe' in facts)) throw new Error('Expected a file')
    expect(facts).toHaveProperty('program.outputs.picture.format', 'webp')
    expect(facts).toMatchObject({ mimeType: 'image/webp', width: 40, height: 60 })
    const written = await readFile(output)
    expect(written.length).toBe(facts.size)
    expect(same(written, (await convert(files.turned, facts.recipe)).bytes)).toBe(true)
    await expect(run(photo, output)).rejects.toThrow('exists already')
    await expect(run(photo, join(folder, 'a.png'), '--format', 'jpeg')).rejects.toThrow(
      'its name ends in .png',
    )
    await expect(run(photo, join(folder, 'a.png'), '--max-pixels', '0')).rejects.toThrow(
      '--max-pixels is 0. Use a whole number of at least 1.',
    )
  })

  it('asks for a choice with exit code 2 and the suggestion on standard output', () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['src/analysis/measurements/cli.ts', 'convert', lif, join(folder, 'a.png')],
      { encoding: 'utf8', timeout: 15_000 },
    )
    expect([status, stderr]).toEqual([2, ''])
    expect(JSON.parse(stdout)).toMatchObject({ suggested: { format: 'png' } })
  })
})

it('refuses a picture with a very long side before it plans the work', async () => {
  const header = "{'descr': '|u1', 'fortran_order': False, 'shape': (2000000, 1), }".padEnd(117)
  const file = Buffer.concat([
    Buffer.from([0x93, 78, 85, 77, 80, 89, 1, 0, 118, 0]),
    Buffer.from(`${header}\n`),
    Buffer.alloc(2_000_000, 7),
  ])
  await expect(convertPortable(file, { format: 'png' })).rejects.toThrow(
    /1 x 2000000 pixels, and a side can have 100000\. Choose a smaller region/u,
  )
  // Files that keep the values have no such limit.
  expect((await convertPortable(file, { format: 'npy' })).size).toBe(2_000_128)
})
